#!/usr/bin/env node
'use strict';
// Restauração offline (aplicativo FECHADO): útil quando o banco atual está corrompido e o aplicativo não sobe, ou para ensaiar o procedimento.
// Uso: node scripts/restore.js <nome-da-cópia> --confirm RESTAURAR     (DB_PATH e AUTO_BACKUP_DIR iguais aos do aplicativo, se personalizados)
// Faz o mesmo que a tela: valida a cópia, guarda uma cópia de segurança do banco atual (ou os arquivos brutos, se ilegível) e troca o banco. Rollback: rode de novo com a cópia "contas-pre-restore-*".
const path = require('node:path');
const B = require('../backup');
const DB = require('../db');

const args = process.argv.slice(2); const name = args.find((a) => !a.startsWith('--') && a !== args[args.indexOf('--confirm') + 1]);
const confirm = args[args.indexOf('--confirm') + 1];
const dbPath = path.resolve(process.env.DB_PATH || path.join(__dirname, '..', 'contas.sqlite'));
const dir = path.resolve(process.env.AUTO_BACKUP_DIR || path.join(__dirname, '..', '..', 'backups', 'auto'));
const stop = (m, code = 1) => { console.error(m); process.exit(code); };

if (!name || args.indexOf('--confirm') < 0) stop('Uso: node scripts/restore.js <nome-da-cópia> --confirm RESTAURAR\nCópias em ' + dir + ':\n  ' + (B.listBackups(dir).map((i) => i.name).join('\n  ') || '(nenhuma)'), 2);
if (B.isInUse(dbPath)) stop('O banco está aberto por outro processo. Feche o aplicativo e tente de novo.');
const rq = B.requestRestore({ dbPath, dir, name, confirm }); if (rq.error) stop(`Recusado: ${rq.error}`);
const r = B.applyPendingRestore({ dbPath, dir, schemaVersion: DB.SCHEMA_VERSION });
if (!r.ok) stop(`Restauração NÃO aplicada: ${r.error}`);
console.log(`Restauração aplicada a partir de ${r.from}. Cópia de segurança do banco anterior: ${r.preRestore || 'nenhuma'}.\nAbra o aplicativo normalmente (bancos de esquema antigo são migrados na partida).`);
