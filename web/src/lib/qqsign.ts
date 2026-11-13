/** 回调签名：QQ 开放平台用 Ed25519，密钥就是机器人 AppSecret。 */

import { createPrivateKey, createPublicKey, sign, verify } from "node:crypto"

const PKCS8_ED25519 = Buffer.from("302e020100300506032b657004220420", "hex")

/** 官方约定：secret 循环补足 32 字节，截断后作为 Ed25519 种子。 */
function keyOf(secret: string) {
  let seed = Buffer.from(secret, "utf8")
  while (seed.length < 32) seed = Buffer.concat([seed, seed])
  return createPrivateKey({
    key: Buffer.concat([PKCS8_ED25519, seed.subarray(0, 32)]),
    format: "der",
    type: "pkcs8",
  })
}

/** 回调地址校验：签名内容是 event_ts + plain_token。 */
export function signSecret(secret: string, msg: string): string {
  return sign(null, Buffer.from(msg, "utf8"), keyOf(secret)).toString("hex")
}

/** 事件验签：签名内容是 X-Signature-Timestamp + 原始请求体。 */
export function verifySecret(secret: string, msg: string, hex: string): boolean {
  try {
    return verify(null, Buffer.from(msg, "utf8"), createPublicKey(keyOf(secret)), Buffer.from(hex, "hex"))
  } catch {
    return false
  }
}
