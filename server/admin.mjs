#!/usr/bin/env node
/**
 * Local admin bootstrap / recovery CLI.
 *
 * Credentials are never accepted as arguments and never hardcoded: the
 * password is read from standard input (hidden when a TTY is attached). The
 * username and display name may be flags or prompted. This tool talks to
 * SQLite directly; it does not start an HTTP server.
 *
 *   node server/admin.mjs --db ./data/community.sqlite --username site.admin \
 *     --display-name "Site Admin" --campus rdhs
 *
 *   node server/admin.mjs --db ./data/community.sqlite --username site.admin \
 *     --reset-password
 */
import { readFileSync } from 'node:fs';
import { createInterface } from 'node:readline';

import {
  createStore, createUser, findUserByUsername, hashPassword, issueRecoveryCode, validatePassword
} from './core.mjs';
import { id, now, oneOf } from './utils.mjs';

const USAGE = `Usage:
  node server/admin.mjs --db <sqlite-path> [--username <name>] [--display-name <name>] [--campus rdhs|rdms]
  node server/admin.mjs --db <sqlite-path> --username <name> --reset-password

The password is read from standard input; it is never accepted as a flag.
Environment: COMMUNITY_DB_PATH supplies the default database path.`;

function parseArgs(argv) {
  const options = {
    db: process.env.COMMUNITY_DB_PATH || './data/community.sqlite',
    username: null,
    displayName: null,
    campus: 'rdhs',
    resetPassword: false,
    help: false
  };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === '--help' || arg === '-h') { options.help = true; continue; }
    if (arg === '--reset-password') { options.resetPassword = true; continue; }
    if (arg === '--password' || arg.startsWith('--password=')) {
      throw new Error('Passwords are read from standard input only; do not pass --password.');
    }
    if (arg === '--db' || arg === '--username' || arg === '--display-name' || arg === '--campus') {
      const value = argv[index + 1];
      if (value === undefined || value.startsWith('--')) throw new Error(`${arg} needs a value.`);
      index += 1;
      if (arg === '--db') options.db = value;
      if (arg === '--username') options.username = value;
      if (arg === '--display-name') options.displayName = value;
      if (arg === '--campus') options.campus = value;
      continue;
    }
    throw new Error(`Unknown option: ${arg}`);
  }
  return options;
}

function createInput() {
  if (process.stdin.isTTY) {
    const rl = createInterface({ input: process.stdin, output: process.stdout });
    return {
      tty: true,
      ask(question) {
        return new Promise((resolve) => rl.question(question, resolve));
      },
      async password(question) {
        rl.close();
        return askHidden(question);
      },
      close() {
        rl.close();
      }
    };
  }
  const lines = readFileSync(0, 'utf8').split(/\r?\n/);
  const next = () => (lines.length ? lines.shift() : '');
  return {
    tty: false,
    async ask() { return next(); },
    async password() { return next(); },
    close() {}
  };
}

function askHidden(question) {
  return new Promise((resolve) => {
    const stdin = process.stdin;
    process.stdout.write(question);
    stdin.setRawMode(true);
    stdin.resume();
    stdin.setEncoding('utf8');
    let value = '';
    function finish() {
      stdin.removeListener('data', onData);
      stdin.removeListener('end', finish);
      stdin.setRawMode(false);
      stdin.pause();
      process.stdout.write('\n');
      resolve(value);
    }
    function onData(chunk) {
      for (const character of chunk) {
        if (character === '\r' || character === '\n') return finish();
        if (character === '\u0003') {
          stdin.setRawMode(false);
          process.exit(130);
        }
        if (character === '\u007f' || character === '\b') {
          if (value) {
            value = value.slice(0, -1);
            process.stdout.write('\b \b');
          }
          continue;
        }
        if (character >= ' ') {
          value += character;
          process.stdout.write('*');
        }
      }
    }
    stdin.on('data', onData);
    stdin.once('end', finish);
  });
}

function writeAudit(store, action, { actorId = null, targetId = null, detail = null } = {}) {
  store.put('audit', { id: id(), action, actorId, targetId, ip: 'local-cli', detail, createdAt: now() });
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  if (options.help) {
    console.log(USAGE);
    return;
  }

  const store = createStore(options.db);
  const input = createInput();
  try {
    if (options.resetPassword && !options.username) {
      throw new Error('--reset-password requires --username so the existing admin can be identified.');
    }
    let existing = options.username ? findUserByUsername(store, options.username) : null;
    if (existing && existing.role !== 'admin') {
      throw new Error(
        `Refusing to elevate existing account "${existing.username}" (${existing.role}). ` +
        'Use a different username for the bootstrap administrator.'
      );
    }
    if (options.resetPassword && !existing) {
      throw new Error(`No admin named "${options.username}" exists to reset.`);
    }
    if (existing && !options.resetPassword) {
      throw new Error(
        'An admin with that username already exists. Re-run with --reset-password to rotate the password.'
      );
    }

    let username = options.username;
    let displayName = options.displayName;
    if (!existing) {
      if (!username) username = (await input.ask('Username: ')).trim();
      if (!displayName) displayName = (await input.ask('Display name: ')).trim();
      const campus = oneOf(String(options.campus || '').toLowerCase(), ['rdhs', 'rdms']);
      const password = await input.password('Password: ');
      if (input.tty) {
        const confirmation = await input.password('Confirm password: ');
        if (confirmation !== password) throw new Error('Passwords did not match.');
      }
      const user = createUser(store, {
        username,
        displayName,
        password,
        role: 'admin',
        campus,
        verified: true,
        ageBand: '18+',
        verifiedBy: 'local-cli'
      });
      const recoveryCode = issueRecoveryCode(store, user.id);
      writeAudit(store, 'admin_bootstrap', {
        actorId: user.id, targetId: user.id, detail: { campus }
      });
      console.log(`Created admin "${user.username}" (${user.campus}).`);
      console.log(`Recovery code (shown once, store it securely): ${recoveryCode}`);
      return;
    }

    const password = await input.password('New password: ');
    if (input.tty) {
      const confirmation = await input.password('Confirm new password: ');
      if (confirmation !== password) throw new Error('Passwords did not match.');
    }
    validatePassword(password);
    const updated = {
      ...existing,
      passwordHash: hashPassword(password),
      verified: true,
      approvalStatus: 'approved',
      verifiedAt: existing.verifiedAt ?? now(),
      verifiedBy: existing.verifiedBy ?? 'local-cli',
      passwordChangedAt: now()
    };
    delete updated.recoveryCodeHash;
    delete updated.recoveryCodeIssuedAt;
    store.tx(() => {
      store.put('users', updated);
      for (const session of store.list('sessions')) {
        if (session.userId === existing.id) store.delete('sessions', session.id);
      }
    });
    const recoveryCode = issueRecoveryCode(store, existing.id);
    writeAudit(store, 'admin_password_reset', {
      actorId: existing.id, targetId: existing.id, detail: { source: 'local-cli' }
    });
    console.log(`Password reset for admin "${updated.username}".`);
    console.log(`Recovery code (shown once, store it securely): ${recoveryCode}`);
  } finally {
    input.close();
    store.close();
  }
}

main().catch((error) => {
  console.error(`Error: ${error.message}`);
  process.exitCode = 1;
});
