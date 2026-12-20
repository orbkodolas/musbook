import { createPostgresStore } from '../server/core/store-pg.mjs'
import { createMusbookApp } from '../server/core/app.mjs'

const store = createPostgresStore(process.env.DATABASE_URL)
const app = createMusbookApp(store, { isProd: true })

export default app
