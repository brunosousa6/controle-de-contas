'use strict';
// Semente pessoal (git-ignored): seed.local.js, ou o arquivo apontado por SEED_LOCAL (usado pelos testes públicos, com seed.local.example.js).
// Sem o arquivo devolve {} e todas as sementes pessoais ficam em no-op. Lido sob demanda (não ao carregar) e guardado por caminho.
const path = require('node:path');
const cache = new Map();
module.exports = function localSeed() {
  const f = process.env.SEED_LOCAL ? path.resolve(process.env.SEED_LOCAL) : path.join(__dirname, 'seed.local.js');
  if (!cache.has(f)) { let d = {}; try { d = require(f); } catch (e) { if (e.code !== 'MODULE_NOT_FOUND') throw e; } cache.set(f, d); }
  return cache.get(f);
};
