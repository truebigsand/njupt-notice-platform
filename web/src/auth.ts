import NextAuth from "next-auth"
import Authentik from "next-auth/providers/authentik"

export const { handlers, auth, signIn, signOut } = NextAuth({
  providers: [
    Authentik({
      clientId: process.env.AUTH_AUTHENTIK_ID,
      clientSecret: process.env.AUTH_AUTHENTIK_SECRET,
      issuer: process.env.AUTH_AUTHENTIK_ISSUER,
    }),
  ],
  trustHost: true,
  session: { strategy: "jwt", maxAge: 30 * 24 * 60 * 60 },
  pages: { signIn: "/login" },
  callbacks: {
    async jwt({ token, profile }) {
      if (profile) {
        token.name = (profile.preferred_username as string) ?? profile.name ?? token.name
        token.email = (profile.email as string) ?? token.email
      }
      return token
    },
    authorized({ auth }) {
      return Boolean(auth?.user)
    },
  },
})
