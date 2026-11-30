#!/usr/bin/env node
/**
 * Vérifie la console Cloudflare Pages avant déploiement.
 *
 * La page est servie avec une CSP stricte (`script-src 'self'`) : tout script
 * en ligne casserait le site en production. Ce contrôle attrape ce cas, plus
 * les fichiers manquants, avant que le déploiement ne parte.
 *
 *   node tools/verify-console.mjs
 */

'use strict';

import { readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import assert from 'node:assert';

const ROOT = new URL('..', import.meta.url).pathname;
const DIR = join(ROOT, 'console');
let checks = 0;

function check(condition, label) {
  assert.ok(condition, label);
  checks += 1;
  console.log(`ok : ${label}`);
}

for (const file of ['index.html', 'app.js', 'styles.css', '_headers', '_redirects', 'README.md']) {
  check(existsSync(join(DIR, file)), `fichier présent : ${file}`);
}

const html = readFileSync(join(DIR, 'index.html'), 'utf8');
check(/<title>Console Technoblade<\/title>/.test(html), 'titre de la page');
check(!/<script(?![^>]*\bsrc=)/i.test(html), 'aucun script en ligne (CSP)');
check(!/\son[a-z]+\s*=/i.test(html), 'aucun gestionnaire d’événement en ligne');
check(html.includes('href="./styles.css"'), 'feuille de style liée');
check(html.includes('src="./app.js"'), 'script applicatif lié');
check(html.includes('lang="fr"'), 'page en français');

const app = readFileSync(join(DIR, 'app.js'), 'utf8');
check(!/\beval\s*\(|new Function/.test(app), 'aucune évaluation dynamique');
check(!/document\.write/.test(app), 'aucun document.write');
check(app.includes('/status') && app.includes('/realms') && app.includes('/bot/action'),
  'routes du serveur utilisées');

const headers = readFileSync(join(DIR, '_headers'), 'utf8');
check(/Content-Security-Policy:.*script-src 'self'/.test(headers), 'CSP script-src self');
check(/X-Frame-Options: DENY/.test(headers), 'anti-cadrage');
check(/X-Content-Type-Options: nosniff/.test(headers), 'nosniff');

execFileSync(process.execPath, ['--check', join(DIR, 'app.js')], { stdio: 'pipe' });
check(true, 'syntaxe JavaScript valide');

console.log(`\nconsole : ${checks} vérifications OK`);
