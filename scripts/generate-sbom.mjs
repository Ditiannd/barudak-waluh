import { Buffer } from 'node:buffer';
import { readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = process.cwd();

/**
 * Parses locked npm package entries from pnpm-lock.yaml (`packages:` section).
 * @param {string} lockfileText
 * @returns {Array<{ name: string; version: string; purl: string; sha512?: string }>}
 */
export function parsePnpmLockPackages(lockfileText) {
  const normalized = lockfileText.replace(/\r\n/g, '\n');
  const packagesIdx = normalized.lastIndexOf('\npackages:\n');
  if (packagesIdx === -1) {
    return [];
  }
  const rest = normalized.slice(packagesIdx + '\npackages:\n'.length);
  const nextTopLevel = rest.search(/\n[a-zA-Z]/);
  const section = nextTopLevel === -1 ? rest : rest.slice(0, nextTopLevel);

  /** @type {Array<{ name: string; version: string; purl: string; sha512?: string }>} */
  const components = [];
  /** @type {Set<string>} */
  const seen = new Set();

  /** @type {{ name: string; version: string; purl: string; sha512?: string } | null} */
  let current = null;

  for (const line of section.split(/\r?\n/)) {
    const headerMatch = /^ {2}['"]?(@?[^@\s'"]+)@([^:'"\s()]+)(?:\([^)]*\))?['"]?:\s*$/.exec(line);
    if (headerMatch) {
      const name = headerMatch[1] ?? '';
      const version = headerMatch[2] ?? '';
      const key = `${name}@${version}`;
      if (!name || !version || seen.has(key)) {
        current = null;
        continue;
      }
      seen.add(key);
      const encodedName = name.startsWith('@') ? `%40${name.slice(1)}` : name;
      current = {
        name,
        version,
        purl: `pkg:npm/${encodedName}@${version}`,
      };
      components.push(current);
      continue;
    }

    if (current) {
      const integrityMatch = /integrity:\s*sha512-([A-Za-z0-9+/=]+)/.exec(line);
      if (integrityMatch && integrityMatch[1]) {
        current.sha512 = integrityMatch[1];
      }
    }
  }

  return components.sort((a, b) => a.purl.localeCompare(b.purl));
}

/**
 * Generates a CycloneDX 1.5 JSON SBOM object from package.json and pnpm-lock.yaml.
 * @param {string} rootDir
 */
export function generateSbom(rootDir = ROOT) {
  const pkgJson = JSON.parse(readFileSync(join(rootDir, 'package.json'), 'utf8'));
  const lockfileText = readFileSync(join(rootDir, 'pnpm-lock.yaml'), 'utf8');
  const parsedPackages = parsePnpmLockPackages(lockfileText);

  return {
    bomFormat: 'CycloneDX',
    specVersion: '1.5',
    version: 1,
    metadata: {
      timestamp: new Date().toISOString(),
      component: {
        type: 'application',
        name: typeof pkgJson.name === 'string' ? pkgJson.name : 'barudak-waluh-hub',
        version: typeof pkgJson.version === 'string' ? pkgJson.version : '0.1.0',
      },
    },
    components: parsedPackages.map((pkg) => ({
      type: 'library',
      name: pkg.name,
      version: pkg.version,
      purl: pkg.purl,
      ...(pkg.sha512
        ? {
            hashes: [
              {
                alg: 'SHA-512',
                content: Buffer.from(pkg.sha512, 'base64').toString('hex'),
              },
            ],
          }
        : {}),
    })),
  };
}

const isDirectEntry =
  process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isDirectEntry) {
  const outPath = join(ROOT, 'sbom.cdx.json');
  const sbom = generateSbom(ROOT);
  writeFileSync(outPath, `${JSON.stringify(sbom, null, 2)}\n`, 'utf8');
  console.log(
    `Generated CycloneDX 1.5 SBOM (${sbom.components.length} components) at sbom.cdx.json.`,
  );
}
