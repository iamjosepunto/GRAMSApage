// UBICACION: vite.config.ts
import { build, defineConfig } from 'vite'
import type { Plugin } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { sitemapConFechas } from './sitemap-fechas.ts'

// Dominio propio del sitio, para URLs, canonicals y sitemap
const DOMINIO = 'https://gramsa.page'
const IDIOMAS = ['en', 'es'] as const
const OG_LOCALES = { en: 'en_US', es: 'es_ES' } as const

type Idioma = (typeof IDIOMAS)[number]
type TablaIdiomas = Record<Idioma, string[]>

// Se lee el JSON en vez de importar src/rutas.ts: un import relativo sin
// extension rompe tsc cuando moduleResolution es node16 o nodenext
const RAIZ = process.cwd()
const TABLA = JSON.parse(
  readFileSync(join(RAIZ, 'src', 'slugs.json'), 'utf8')
) as { principal: TablaIdiomas; subs: Record<string, TablaIdiomas> }
const SLUGS = TABLA.principal
const SUBS = TABLA.subs

// Las subrutas se indexan por el slug ingles de su seccion padre
function subsDe(indice: number): TablaIdiomas | null {
  const padre = SLUGS.en[indice]
  return padre && SUBS[padre] ? SUBS[padre] : null
}

function leerDiccionario(idioma: Idioma) {
  const crudo = readFileSync(join(RAIZ, 'src', 'locales', `${idioma}.json`), 'utf8')
  return JSON.parse(crudo) as {
    meta: { title: string }
    descripciones: Record<string, string>
    hero: { title: string }
    secciones: Record<string, string>
    subs: Record<string, string>
  }
}

function escapar(texto: string) {
  return texto.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;')
}

// Sustituye el contenido de una etiqueta meta sin depender del formato ni de
// los saltos de linea, que vite puede haber compactado al compilar
function ponerMeta(html: string, atributo: string, clave: string, valor: string) {
  const patron = new RegExp(`<meta\\s+${atributo}="${clave}"[\\s\\S]*?/?>`, 'i')
  return html.replace(patron, `<meta ${atributo}="${clave}" content="${escapar(valor)}" />`)
}

// Camino de una seccion o subseccion en un idioma dado. Acaba en barra, como la
// carpeta que sirve GitHub Pages: sin ella, cada direccion daria un salto de mas
function caminoDe(idioma: Idioma, indice: number, sub: number | null) {
  const base = `/${idioma}/${SLUGS[idioma][indice]}/`
  if (sub === null) return base
  const tabla = subsDe(indice)
  return tabla ? `${base}${tabla[idioma][sub]}/` : base
}

function paginaDe(plantilla: string, idioma: Idioma, indice: number, sub: number | null = null) {
  const dic = leerDiccionario(idioma)
  const alterno: Idioma = idioma === 'es' ? 'en' : 'es'
  const tabla = subsDe(indice)
  const camino = caminoDe(idioma, indice, sub)
  const url = `${DOMINIO}${camino}`
  // La clave del diccionario es el slug ingles, asi el orden lo manda slugs.json
  const nombre =
    sub === null || !tabla ? dic.secciones[`v${indice}`] : dic.subs[tabla.en[sub]]
  const titulo = `${nombre} | ${dic.hero.title}`
  // Cada pagina tiene su propia descripcion, con el slug ingles por clave, igual que en
  // App.tsx. Si a una pagina nueva le falta, se para la compilacion
  const clave = sub === null || !tabla ? SLUGS.en[indice] : tabla.en[sub]
  const descripcion = dic.descripciones[clave]
  if (!descripcion) throw new Error(`gramsa-prerender: falta descripciones.${clave} en ${idioma}.json`)

  let html = plantilla
  html = html.replace(/<html lang="[^"]*"/i, `<html lang="${idioma}"`)
  html = html.replace(/<title>[\s\S]*?<\/title>/i, `<title>${escapar(titulo)}</title>`)
  html = ponerMeta(html, 'name', 'description', descripcion)
  html = ponerMeta(html, 'property', 'og:title', titulo)
  html = ponerMeta(html, 'property', 'og:description', descripcion)
  html = ponerMeta(html, 'property', 'og:url', url)
  html = ponerMeta(html, 'property', 'og:locale', OG_LOCALES[idioma])
  html = ponerMeta(html, 'property', 'og:locale:alternate', OG_LOCALES[alterno])
  html = html.replace(/<link\s+rel="canonical"[\s\S]*?\/?>/i, `<link rel="canonical" href="${url}" />`)

  // hreflang: le dice al buscador que estas dos paginas son la misma en dos idiomas
  const alternas = [
    `<link rel="alternate" hreflang="${idioma}" href="${url}" />`,
    `<link rel="alternate" hreflang="${alterno}" href="${DOMINIO}${caminoDe(alterno, indice, sub)}" />`,
    `<link rel="alternate" hreflang="x-default" href="${DOMINIO}${caminoDe('es', indice, sub)}" />`
  ].join('\n    ')

  return html.replace(/<\/head>/i, `  ${alternas}\n  </head>`)
}

// Recorre todas las combinaciones de seccion y subseccion que existen
function todasLasRutas() {
  const rutas: { idioma: Idioma; indice: number; sub: number | null }[] = []
  for (const idioma of IDIOMAS) {
    SLUGS[idioma].forEach((_, indice) => {
      rutas.push({ idioma, indice, sub: null })
      const tabla = subsDe(indice)
      if (tabla) tabla[idioma].forEach((__, sub) => rutas.push({ idioma, indice, sub }))
    })
  }
  return rutas
}

// Cada pagina, con la fecha del ultimo dia que cambio su contenido (sitemap-fechas.ts)
function sitemapDe(salida: string) {
  const paginas = todasLasRutas().map((r) => {
    const camino = caminoDe(r.idioma, r.indice, r.sub)
    return { url: `${DOMINIO}${camino}`, html: readFileSync(join(salida, camino, 'index.html'), 'utf8') }
  })
  return sitemapConFechas(RAIZ, salida, paginas)
}

type Pintar = (ruta: { idioma: Idioma; indice: number; sub: number | null }) => Promise<string>

// Compila src/servidor.tsx para Node y devuelve la funcion que convierte una pagina
// en su HTML. Va aparte de la web: se compila en node_modules y se borra al acabar
async function prepararPintor(): Promise<{ pintar: Pintar; limpiar: () => void }> {
  const carpeta = join(RAIZ, 'node_modules', '.gramsa-servidor')
  await build({
    configFile: false,
    root: RAIZ,
    logLevel: 'warn',
    plugins: [react()],
    build: {
      ssr: join(RAIZ, 'src', 'servidor.tsx'),
      outDir: carpeta,
      emptyOutDir: true,
      copyPublicDir: false,
      rollupOptions: { output: { entryFileNames: 'servidor.mjs' } }
    }
  })
  const modulo = (await import(pathToFileURL(join(carpeta, 'servidor.mjs')).href)) as { pintar: Pintar }
  return { pintar: modulo.pintar, limpiar: () => rmSync(carpeta, { recursive: true, force: true }) }
}

// Mete el contenido en #root. Si la plantilla cambia y no lo encuentra, se para la
// compilacion: es mejor no publicar que publicar paginas vacias
function conContenido(html: string, contenido: string) {
  const hueco = '<div id="root"></div>'
  if (!html.includes(hueco)) throw new Error('gramsa-prerender: falta el #root vacio en index.html')
  if (!contenido.includes('<a ')) throw new Error('gramsa-prerender: una pagina ha salido sin contenido')
  // La marca data-escrito es la que esconde index.html hasta que arranca la web
  return html.replace(hueco, () => `<div id="root">${contenido.replace('<div ', '<div data-escrito ')}</div>`)
}

// Genera una carpeta por ruta, cada una con su index.html propio. Asi GitHub
// Pages responde 200 con el titulo correcto sin redirigir a nada
function prerenderizar(): Plugin {
  return {
    name: 'gramsa-prerender',
    apply: 'build',
    async closeBundle() {
      const salida = join(RAIZ, 'dist')
      const raiz = join(salida, 'index.html')
      const plantilla = readFileSync(raiz, 'utf8')
      const { pintar, limpiar } = await prepararPintor()
      let generadas = 0

      for (const r of todasLasRutas()) {
        const carpeta = join(salida, ...caminoDe(r.idioma, r.indice, r.sub).split('/').filter(Boolean))
        mkdirSync(carpeta, { recursive: true })
        writeFileSync(
          join(carpeta, 'index.html'),
          conContenido(paginaDe(plantilla, r.idioma, r.indice, r.sub), await pintar(r)),
          'utf8'
        )
        generadas++
      }

      // La raiz apunta a la primera seccion en espanol para no duplicar contenido
      const portada = plantilla.replace(
        /<link\s+rel="canonical"[\s\S]*?\/?>/i,
        `<link rel="canonical" href="${DOMINIO}${caminoDe('es', 0, null)}" />`
      )
      writeFileSync(
        raiz,
        conContenido(portada, await pintar({ idioma: 'es', indice: 0, sub: null })),
        'utf8'
      )
      limpiar()

      // Red de seguridad: cualquier direccion inventada carga la web igualmente.
      // Va sin contenido: no es una pagina de verdad y no hay que ensenarsela a Google
      writeFileSync(join(salida, '404.html'), portada, 'utf8')
      writeFileSync(join(salida, 'sitemap.xml'), sitemapDe(salida), 'utf8')

      console.log(`gramsa-prerender: ${generadas} paginas, 404.html y sitemap.xml`)
    }
  }
}

export default defineConfig({
  // Dominio propio: el sitio se sirve desde la raiz, no desde /gramsa/
  base: '/',
  plugins: [react(), tailwindcss(), prerenderizar()],
  build: {
    outDir: 'dist',
    sourcemap: false,
    // El programa y los estilos conservan siempre el mismo nombre. Con un nombre distinto
    // en cada publicacion, quien tuviera guardada la pagina anterior pediria un archivo
    // que ya no existe y la veria en blanco. Las fuentes no cambian: siguen con su huella
    rollupOptions: {
      output: {
        entryFileNames: 'assets/[name].js',
        assetFileNames: (archivo) =>
          archivo.names.some((nombre) => nombre.endsWith('.css'))
            ? 'assets/[name][extname]'
            : 'assets/[name]-[hash][extname]'
      }
    }
  }
})
