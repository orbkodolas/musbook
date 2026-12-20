import 'dotenv/config'
import { createMemoryStore } from './core/store-mem.mjs'
import { createPostgresStore } from './core/store-pg.mjs'
import { createMusbookApp } from './core/app.mjs'

const isProd = process.env.NODE_ENV === 'production'
const store = process.env.DATABASE_URL
  ? createPostgresStore(process.env.DATABASE_URL)
  : createMemoryStore()

const app = createMusbookApp(store, { isProd })
const port = Number(process.env.PORT) || 8790

app.listen(port, '0.0.0.0', () => {
  console.log(`Musbook API ${port} (${process.env.DATABASE_URL ? 'postgres' : 'local-json'})`)
})
