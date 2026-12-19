import { readFile } from 'node:fs/promises';

const INDEX = 'index.json';
const SEMVER = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/;
const PACKAGE = /^[a-z0-9][a-z0-9_.-]*\/[a-z0-9][a-z0-9_.-]*$/i;
const CHECKSUM = /^sha256:[0-9a-f]{64}$/;
const MAX_ARCHIVE_BYTES = 64 * 1024 * 1024;

const errors = [];
const fail = (where, message) => errors.push(`${where}: ${message}`);

const studly = (value) =>
    value
        .replace(/[-_]+/g, ' ')
        .replace(/\s+/g, ' ')
        .trim()
        .split(' ')
        .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
        .join('');

const text = (entry, field) => (typeof entry[field] === 'string' ? entry[field].trim() : '');

let index;

try {
    index = JSON.parse(await readFile(INDEX, 'utf8'));
} catch (error) {
    console.error(`${INDEX}: ${error.message}`);
    process.exit(1);
}

if (!Array.isArray(index.modules)) {
    console.error(`${INDEX}: "modules" must be an array.`);
    process.exit(1);
}

const seenNames = new Map();
const seenFolders = new Map();
const seenVersions = new Map();

for (const [position, entry] of index.modules.entries()) {
    const where = `modules[${position}]`;

    if (typeof entry !== 'object' || entry === null || Array.isArray(entry)) {
        fail(where, 'must be an object');
        continue;
    }

    const name = text(entry, 'name');
    const folder = text(entry, 'folder');
    const version = text(entry, 'version');
    const download = text(entry, 'download');
    const checksum = text(entry, 'checksum');

    for (const field of ['name', 'folder', 'title', 'description', 'author', 'version', 'repository', 'download']) {
        if (text(entry, field) === '') {
            fail(where, `"${field}" is required`);
        }
    }

    if (name !== '' && !PACKAGE.test(name)) {
        fail(where, `"name" ${JSON.stringify(name)} is not a vendor/package`);
    }

    if (name !== '' && folder !== '' && folder !== studly(name.split('/').pop())) {
        fail(where, `"folder" must be "${studly(name.split('/').pop())}" for ${name}`);
    }

    if (version !== '' && !SEMVER.test(version)) {
        fail(where, `"version" ${JSON.stringify(version)} is not semver`);
    }

    if (download !== '' && !/^https:\/\//.test(download)) {
        fail(where, `"download" must be an https URL`);
    }

    if (checksum === '') {
        fail(where, '"checksum" is required (sha256:<hex>)');
    } else if (!CHECKSUM.test(checksum)) {
        fail(where, `"checksum" ${JSON.stringify(checksum)} is not sha256:<64 hex>`);
    }

    for (const [field, seen] of [['name', seenNames], ['folder', seenFolders]]) {
        const value = field === 'name' ? name : folder;

        if (value === '') {
            continue;
        }

        if (seen.has(value)) {
            fail(where, `${field} ${JSON.stringify(value)} duplicates modules[${seen.get(value)}]`);
        } else {
            seen.set(value, position);
        }
    }

    if (name !== '' && version !== '') {
        const key = `${name}@${version}`;

        if (seenVersions.has(key)) {
            fail(where, `${key} was already published at modules[${seenVersions.get(key)}]`);
        } else {
            seenVersions.set(key, position);
        }
    }

    if (download === '' || checksum === '') {
        continue;
    }

    let response;

    try {
        response = await fetch(download, { redirect: 'follow' });
    } catch (error) {
        fail(where, `"download" is not reachable (${error.cause?.code ?? error.message})`);
        continue;
    }

    if (!response.ok) {
        fail(where, `"download" returned HTTP ${response.status}`);
        continue;
    }

    const bytes = new Uint8Array(await response.arrayBuffer());

    if (bytes.byteLength > MAX_ARCHIVE_BYTES) {
        fail(where, `archive is larger than ${MAX_ARCHIVE_BYTES} bytes`);
        continue;
    }

    if (bytes[0] !== 0x50 || bytes[1] !== 0x4b) {
        fail(where, '"download" did not serve a zip archive');
        continue;
    }

    const actual = `sha256:${[...new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))]
        .map((byte) => byte.toString(16).padStart(2, '0'))
        .join('')}`;

    if (actual !== checksum.toLowerCase()) {
        fail(where, `checksum mismatch: published ${checksum}, archive is ${actual}`);
    }
}

if (errors.length > 0) {
    console.error(errors.map((error) => `✗ ${error}`).join('\n'));
    process.exit(1);
}

console.log(`✓ ${index.modules.length} module entries valid`);
