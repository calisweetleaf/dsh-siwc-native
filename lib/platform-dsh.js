/**
 * DSH vault platform (M3, lane8 §5): the only module that resolves
 * `dsh-atomic-write` / `dsh-home-paths`. `AccountsStore` takes a `VaultPlatform`
 * by injection, so the store itself no longer couples to the host. The default
 * `dshVaultPlatform` prefers the DSH host packages when present (e.g. inside the
 * DSH runtime or workspace dev tree) and falls back cleanly to exact-parity Node
 * stdlib implementations when `lib/bin.js` or `lib/discover.js` runs standalone
 * inside a DSH profile where `@deepseek-ai/*` peers are not on disk.
 *
 * @module dsh-chatgpt-siwc/platform-dsh
 */
import { createHash, randomBytes } from 'node:crypto';
import { lstat, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
const nodeRequire = createRequire(import.meta.url);
function isMissingModuleError(error) {
    const code = error?.code;
    return code === 'ERR_MODULE_NOT_FOUND' || code === 'MODULE_NOT_FOUND';
}
let cachedHomePaths;
function tryLoadHomePaths() {
    if (cachedHomePaths !== undefined)
        return cachedHomePaths ?? undefined;
    try {
        const loaded = nodeRequire('@deepseek-ai/dsh-home-paths');
        if (typeof loaded.dshHomePath === 'function') {
            cachedHomePaths = { dshHomePath: loaded.dshHomePath };
            return cachedHomePaths;
        }
        cachedHomePaths = null;
        return undefined;
    }
    catch (error) {
        if (!isMissingModuleError(error))
            throw error;
        cachedHomePaths = null;
        return undefined;
    }
}
let cachedAtomicWritePromise;
async function tryLoadAtomicWrite() {
    if (cachedAtomicWritePromise !== undefined)
        return cachedAtomicWritePromise;
    cachedAtomicWritePromise = (async () => {
        try {
            const loaded = (await import('@deepseek-ai/dsh-atomic-write'));
            if (typeof loaded.withFileLock === 'function' && typeof loaded.writeFileAtomic === 'function') {
                return { withFileLock: loaded.withFileLock, writeFileAtomic: loaded.writeFileAtomic };
            }
            return undefined;
        }
        catch (error) {
            if (!isMissingModuleError(error)) {
                cachedAtomicWritePromise = undefined;
                throw error;
            }
            return undefined;
        }
    })();
    return cachedAtomicWritePromise;
}
function expandHomePath(path) {
    if (path === '~')
        return homedir();
    if (path.startsWith('~/') || path.startsWith('~\\'))
        return join(homedir(), path.slice(2));
    return path;
}
function fallbackDshHomePath(...segments) {
    const fromEnv = process.env['DSH_HOME'];
    const selected = fromEnv !== undefined && fromEnv.trim().length > 0
        ? fromEnv
        : join(homedir(), '.dsh');
    return join(resolve(expandHomePath(selected)), ...segments);
}
async function fallbackWriteFileAtomic(filename, content, options) {
    await mkdir(dirname(filename), { recursive: true, mode: options.dirMode });
    const temp = `${filename}.${randomBytes(6).toString('hex')}.tmp`;
    try {
        await writeFile(temp, content, { mode: options.mode, flag: 'wx' });
        await rename(temp, filename);
    }
    catch (error) {
        await rm(temp, { force: true });
        throw error;
    }
}
async function isLockContention(error, lockPath) {
    const code = error?.code;
    if (code === 'EEXIST')
        return true;
    if (code !== 'EPERM')
        return false;
    try {
        await lstat(lockPath);
        return true;
    }
    catch {
        return false;
    }
}
function holderExited(record) {
    if (!/^\d+\n$/u.test(record))
        return false;
    const pid = Number(record.trim());
    if (pid === 0 || pid > 0x7fffffff)
        return false;
    if (pid === process.pid)
        return false;
    try {
        process.kill(pid, 0);
        return false;
    }
    catch (error) {
        return error.code === 'ESRCH';
    }
}
async function readLockRecord(lockPath) {
    try {
        return await readFile(lockPath, 'utf8');
    }
    catch {
        return undefined;
    }
}
async function takeOverExitedLock(lockPath) {
    const record = await readLockRecord(lockPath);
    if (record === undefined || !holderExited(record))
        return false;
    const claim = `${lockPath}.takeover-${createHash('sha256').update(record).digest('hex').slice(0, 16)}`;
    try {
        await writeFile(claim, `${process.pid}\n`, { mode: 0o600, flag: 'wx' });
    }
    catch (error) {
        const code = error.code;
        if (code === 'EEXIST' || code === 'EPERM')
            return false;
        throw error;
    }
    try {
        if (await readLockRecord(lockPath) !== record || !holderExited(record))
            return false;
        try {
            await rm(lockPath, { force: true });
        }
        catch {
            return false;
        }
        return true;
    }
    finally {
        await rm(claim, { force: true }).catch(() => undefined);
    }
}
const LOCK_RETRY_INITIAL_MS = 20;
const LOCK_RETRY_MAX_MS = 200;
const DEFAULT_LOCK_WAIT_MS = 2_000;
async function fallbackWithFileLock(filename, operation, options) {
    const lockPath = `${filename}.lock`;
    const deadline = Date.now() + (options?.waitMs ?? DEFAULT_LOCK_WAIT_MS);
    let delay = LOCK_RETRY_INITIAL_MS;
    for (;;) {
        options?.signal?.throwIfAborted();
        try {
            await writeFile(lockPath, `${process.pid}\n`, { mode: 0o600, flag: 'wx' });
            break;
        }
        catch (error) {
            if (!await isLockContention(error, lockPath))
                throw error;
            if (await takeOverExitedLock(lockPath))
                continue;
        }
        if (Date.now() >= deadline) {
            throw new Error(`atomic-write: timed out waiting for the writer lock at ${lockPath}`);
        }
        await wait(delay, undefined, { signal: options?.signal });
        delay = Math.min(delay * 2, LOCK_RETRY_MAX_MS);
    }
    try {
        options?.signal?.throwIfAborted();
        return await operation();
    }
    finally {
        await rm(lockPath, { force: true });
    }
}
/** The DSH-backed platform (with standalone Node stdlib fallback when DSH peers are absent). */
export const dshVaultPlatform = {
    defaultPath: () => {
        const host = tryLoadHomePaths();
        return host !== undefined
            ? host.dshHomePath('chatgpt-siwc', 'accounts.json')
            : fallbackDshHomePath('chatgpt-siwc', 'accounts.json');
    },
    async withLock(file, op, opts) {
        const host = await tryLoadAtomicWrite();
        return host !== undefined ? host.withFileLock(file, op, opts) : fallbackWithFileLock(file, op, opts);
    },
    async writeAtomic(file, text, opts) {
        const host = await tryLoadAtomicWrite();
        return host !== undefined ? host.writeFileAtomic(file, text, opts) : fallbackWriteFileAtomic(file, text, opts);
    },
    isLockTimeout: (err) => err instanceof Error
        && err.message.startsWith('atomic-write: timed out waiting for the writer lock at '),
};
//# sourceMappingURL=platform-dsh.js.map