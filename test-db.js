require('dotenv').config();
const mysql = require('mysql2/promise');

async function test() {
  try {
    console.log('Connecting with:', {
      host: process.env.DB_HOST,
      user: process.env.DB_USER,
      password: process.env.DB_PASSWORD,
      database: process.env.DB_NAME,
      port: process.env.DB_PORT
    });

    const conn = await mysql.createConnection({
      host: process.env.DB_HOST || 'localhost',
      user: process.env.DB_USER || 'root',
      password: process.env.DB_PASSWORD || '',
      database: process.env.DB_NAME || 'aurora',
      port: parseInt(process.env.DB_PORT) || 3306
    });

    const [rows] = await conn.query('SELECT 1 AS result');
    console.log('✅ Success:', rows);
    await conn.end();
    process.exit(0);
  } catch (err) {
    console.error('❌ Error:', err.message);
    process.exit(1);
  }
}

test();