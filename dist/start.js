// Runs 3 processes. The worker is separate so it can crash and restart alone.
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
if (existsSync('.env'))
    process.loadEnvFile();
const here = fileURLToPath(new URL('.', import.meta.url));
const ts = here.endsWith('/src/');
const run = (name) => {
    const file = here + name + (ts ? '.ts' : '.js');
    const args = ts ? ['--import', 'tsx', file] : [file];
    spawn(process.execPath, args, { stdio: 'inherit' }).on('exit', () => {
        console.log(name, 'exited, restarting');
        setTimeout(() => run(name), 2000);
    });
};
['provider', 'server', 'worker'].forEach(run);
