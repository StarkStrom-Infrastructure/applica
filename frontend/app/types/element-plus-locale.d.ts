// element-plus ships its dist/locale/*.mjs files without type declarations
declare module 'element-plus/dist/locale/*.mjs' {
  import type { Language } from 'element-plus/es/locale'

  const language: Language
  export default language
}
