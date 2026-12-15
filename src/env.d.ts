/// <reference types="vite/client" />
declare module '*.css'

interface ImportMetaEnv {
  /** Identity provider end-session URL used by "Sign out" (optional; see README). */
  readonly VITE_LOGOUT_URL?: string
}
