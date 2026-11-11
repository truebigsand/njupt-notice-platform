"""把群消息里的附件与链接内容取下来并抽出可读文本，供模型一并分析。"""

import io
import ipaddress
import re
import socket
import zipfile
from html import unescape

import httpx
from pypdf import PdfReader

MAX_BYTES = 8 << 20  # 单个附件下载上限
MAX_CHARS = 4000  # 单个附件喂给模型的字符上限
TEXT_EXT = (".txt", ".md", ".csv", ".json", ".log", ".xml", ".html", ".htm", ".yml", ".yaml", ".ini", ".srt")
MAX_LINKS = 3  # 单条消息最多抓几个链接
URL_RE = re.compile(r"https?://[^\s，。、；：！？（）【】《》\"'<>]+")
MEDIA_RE = re.compile(r"\.(?:jpe?g|png|gif|webp|bmp|mp4|mp3|m4a|zip|rar|7z|apk)(?:\?|$)", re.I)
UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0 Safari/537.36"


def _clean(text: str) -> str:
    text = re.sub(r"[ \t\r\f\v]+", " ", text)
    return re.sub(r"\n{3,}", "\n\n", text).strip()[:MAX_CHARS]


def _docx(blob: bytes) -> str:
    with zipfile.ZipFile(io.BytesIO(blob)) as z:
        xml = z.read("word/document.xml").decode("utf-8", "ignore")
    return _clean(re.sub(r"<[^>]+>", "", re.sub(r"</w:p>", "\n", xml)))


def _xlsx(blob: bytes) -> str:
    with zipfile.ZipFile(io.BytesIO(blob)) as z:
        shared: list[str] = []
        if "xl/sharedStrings.xml" in z.namelist():
            sx = z.read("xl/sharedStrings.xml").decode("utf-8", "ignore")
            for si in re.findall(r"<si>(.*?)</si>", sx, re.S):
                shared.append("".join(re.findall(r"<t[^>]*>(.*?)</t>", si, re.S)))
        out: list[str] = []
        for name in sorted(n for n in z.namelist() if re.match(r"xl/worksheets/sheet\d+\.xml$", n)):
            wx = z.read(name).decode("utf-8", "ignore")
            for row in re.findall(r"<row[^>]*>(.*?)</row>", wx, re.S):
                cells = []
                for attrs, body in re.findall(r"<c\b([^>]*)>(.*?)</c>", row, re.S):
                    # 共享字符串表里的单元格只存下标，必须回表取词，否则整列是数字
                    kind = (re.search(r't="([^"]+)"', attrs) or [None, ""])[1]
                    val = (re.search(r"<v>(.*?)</v>", body, re.S) or [None, ""])[1]
                    if kind == "s" and val.isdigit() and int(val) < len(shared):
                        cells.append(shared[int(val)])
                    elif kind == "inlineStr":
                        cells.append("".join(re.findall(r"<t[^>]*>(.*?)</t>", body, re.S)))
                    else:
                        cells.append(val)
                line = " | ".join(c for c in cells if c)
                if line.strip():
                    out.append(line)
    return _clean("\n".join(out))


def _doc(blob: bytes) -> str:
    """Word 97-2003：正文以 UTF-16LE 存在 OLE 容器里，扫出可读片段即可。"""
    text = blob.decode("utf-16-le", "ignore")
    return _clean("\n".join(re.findall(r"[\u4e00-\u9fff\u3000-\u303f\uff00-\uffefA-Za-z0-9]{8,}", text)))


def _pdf(blob: bytes) -> str:
    reader = PdfReader(io.BytesIO(blob))
    parts: list[str] = []
    got = 0
    for page in reader.pages:  # 够长就不再解析后面的页
        text = page.extract_text() or ""
        parts.append(text)
        got += len(text)
        if got >= MAX_CHARS:
            break
    return _clean("\n".join(parts))


def extract_text(name: str, blob: bytes) -> str:
    """按扩展名抽文本，不支持的类型返回空串。"""
    lower = (name or "").lower()
    for ext, func in ((".docx", _docx), (".doc", _doc), (".xlsx", _xlsx), (".pdf", _pdf)):
        if lower.endswith(ext):
            try:
                return func(blob)
            except Exception:
                return ""
    if lower.endswith(TEXT_EXT):
        for enc in ("utf-8", "gb18030"):
            try:
                return _clean(blob.decode(enc))
            except UnicodeDecodeError:
                continue
    return ""


CGNAT = ipaddress.ip_network("100.64.0.0/10")  # 运营商共享地址段，Tailscale 也在这里


def _safe(url: str) -> bool:
    """只允许访问公网 http(s)：协议、字面 IP、解析后的地址都要过一遍内网检查。"""
    try:
        u = httpx.URL(url)
    except Exception:
        return False
    if u.scheme not in ("http", "https"):
        return False
    host = u.host or ""
    if not host:
        return False
    try:
        infos = socket.getaddrinfo(host, None)
    except Exception:
        return False
    for info in infos:
        try:
            ip = ipaddress.ip_address(info[4][0].split("%", 1)[0])
        except ValueError:      # 带 scope id 或畸形地址，判为不可访问
            return False
        if (ip.is_private or ip.is_loopback or ip.is_link_local
                or ip.is_reserved or ip.is_multicast or ip in CGNAT):
            return False
    return True


REDIRECTS = (301, 302, 303, 307, 308)
MAX_HOPS = 3


def _next_url(base: str, resp) -> str | None:
    """拿到下一跳的绝对地址；不是跳转就返回 None。"""
    if resp.status_code not in REDIRECTS:
        return None
    loc = resp.headers.get("location")
    if not loc:
        return None
    try:
        return str(httpx.URL(base).join(loc))
    except Exception:
        return None


async def fetch(name: str, url: str) -> tuple[bytes, str]:
    """下载附件并抽文本，返回 (原始字节, 文本)；失败返回 (b"", "")。

    自己跟跳转：每一跳都要重新过内网检查，否则公网地址 302 到 127.0.0.1 就绕开了。
    """
    if not url or not _safe(url):
        return b"", ""
    try:
        blob = b""
        async with httpx.AsyncClient(timeout=30, follow_redirects=False) as client:
            for _ in range(MAX_HOPS + 1):
                async with client.stream("GET", url) as resp:
                    nxt = _next_url(url, resp)
                    if nxt is not None:
                        if not _safe(nxt):
                            print(f"[attach] 跳转到不允许的地址，放弃：{nxt.split('?')[0][:80]}", flush=True)
                            return b"", ""
                        url = nxt
                        continue
                    resp.raise_for_status()
                    async for chunk in resp.aiter_bytes():
                        blob += chunk
                        if len(blob) >= MAX_BYTES:
                            break
                break
    except Exception as e:
        print(f"[attach] 下载失败 {type(e).__name__}: {url.split('?')[0][:80]}", flush=True)
        return b"", ""
    return blob, extract_text(name, blob)


def links(text: str) -> list[str]:
    """从消息正文里挑出值得抓的链接，去重并滤掉直链媒体。"""
    out: list[str] = []
    for url in URL_RE.findall(text or ""):
        url = url.rstrip(".,;:)]}\"'")
        if url not in out and not MEDIA_RE.search(url):
            out.append(url)
    return out[:MAX_LINKS]


def _page(raw: str) -> tuple[str, str]:
    """从网页里粗略抽出标题与正文；公众号文章只取正文那一块。"""
    head = re.search(r"(?is)<title[^>]*>(.*?)</title>", raw)
    if not head or not head.group(1).strip():
        # 公众号的 <title> 由脚本填，真实标题在 og:title 或 msg_title 里
        head = re.search(r'(?is)<meta[^>]+property="og:title"[^>]+content="([^"]*)"', raw) or re.search(
            r"""(?is)var\s+msg_title\s*=\s*['"]([^'"]+)""", raw
        )
    title = unescape(re.sub(r"\s+", " ", head.group(1)).strip())[:80] if head else ""
    at = raw.find('id="js_content"')  # 公众号正文起点，后面多半是页脚
    if at > 0:
        gt = raw.find(">", at)
        raw = raw[gt + 1 :] if gt > 0 else raw[at:]
    body = raw[:600000]
    body = re.sub(r"(?is)<(script|style|noscript)[^>]*>.*?</\1>", " ", body)
    body = re.sub(r"(?i)<br\s*/?>|</(?:p|div|h[1-6]|li|tr|section)>", "\n", body)
    return title, _clean(unescape(re.sub(r"(?s)<[^>]+>", " ", body)))


async def fetch_url(url: str) -> tuple[str, str]:
    """抓一个网页并抽正文，返回 (标题, 文本)；失败返回 ("", "")。跳转同样逐跳校验。"""
    if not _safe(url):
        return "", ""
    try:
        async with httpx.AsyncClient(timeout=20, follow_redirects=False, headers={"User-Agent": UA}) as client:
            resp = None
            for _ in range(MAX_HOPS + 1):
                resp = await client.get(url)
                nxt = _next_url(url, resp)
                if nxt is None:
                    break
                if not _safe(nxt):
                    print(f"[attach] 跳转到不允许的地址，放弃：{nxt.split('?')[0][:80]}", flush=True)
                    return "", ""
                url = nxt
            if resp is None:
                return "", ""
            resp.raise_for_status()
            if "html" not in resp.headers.get("content-type", ""):
                return "", ""
            return _page(resp.text[:2_000_000])
    except Exception as e:
        print(f"[attach] 抓网页失败 {type(e).__name__}: {url.split('?')[0][:80]}", flush=True)
        return "", ""
