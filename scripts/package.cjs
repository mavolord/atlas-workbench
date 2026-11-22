const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const root = path.resolve(__dirname, '..');
const manifest = require('../package.json');
const targets = ['darwin-arm64', 'darwin-x64', 'win32-x64'];
const output = path.join(root, 'release');
const requested = process.argv.slice(2);

function buildArchive(target) {
    const [platform, cpu] = target.split('-');
    const stage = fs.mkdtempSync(path.join(os.tmpdir(), 'atlas-workbench-package-'));
    const extension = path.join(stage, manifest.name);
    const archiveName = `${manifest.name}-${manifest.version}-${target}.zip`;
    // Keep the temporary archive on the output volume for the final rename.
    const pending = fs.mkdtempSync(path.join(output, '.pack-'));
    const archive = path.join(pending, archiveName);
    try {
        fs.mkdirSync(extension);
        for (const name of ['package.json', 'package-lock.json', '.npmrc', 'dist', 'i18n', 'README.md']) {
            fs.cpSync(path.join(root, name), path.join(extension, name), { recursive: true });
        }
        execFileSync(process.execPath, [process.env.npm_execpath, 'ci', '--omit=dev', '--include=optional',
            '--ignore-scripts', '--no-bin-links', '--no-audit', '--no-fund', `--os=${platform}`, `--cpu=${cpu}`],
        { cwd: extension, stdio: 'inherit' });

        // npm can report success even when an optional native package failed to install.
        const img = path.join(extension, 'node_modules', '@img');
        const binding = path.join(img, `sharp-${target}`, 'lib');
        if (!fs.readdirSync(binding).some(file => file.endsWith('.node'))) {
            throw new Error(`Missing sharp binary for ${target}`);
        }
        const libraries = platform === 'darwin' ? path.join(img, `sharp-libvips-${target}`, 'lib') : binding;
        const suffix = platform === 'darwin' ? '.dylib' : '.dll';
        if (!fs.readdirSync(libraries).some(file => file.includes('vips') && file.endsWith(suffix))) {
            throw new Error(`Missing libvips for ${target}`);
        }
        for (const name of ['package-lock.json', '.npmrc']) fs.unlinkSync(path.join(extension, name));
        if (process.platform === 'win32') {
            execFileSync('tar.exe', ['-a', '-cf', archive, manifest.name], { cwd: stage });
        } else {
            execFileSync('zip', ['-q', '-r', archive, manifest.name], { cwd: stage });
        }
        fs.renameSync(archive, path.join(output, archiveName));
        console.log(path.join(output, archiveName));
    } finally {
        fs.rmSync(stage, { recursive: true, force: true });
        fs.rmSync(pending, { recursive: true, force: true });
    }
}

if (requested.some(target => !targets.includes(target))) {
    throw new Error(`Supported targets: ${targets.join(', ')}`);
}
fs.mkdirSync(output, { recursive: true });
for (const target of new Set(requested.length ? requested : targets)) buildArchive(target);
