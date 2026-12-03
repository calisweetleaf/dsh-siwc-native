#!/usr/bin/env node
/**
 * Thin CLI over the plugin's programmatic surface — the operator's way
 * to drive sign-in without the harness running:
 *
 *   dsh-chatgpt-siwc login [--name "DSH SIWC"] [--new]
 *   dsh-chatgpt-siwc doctor
 *   dsh-chatgpt-siwc discover [--refresh] [--json]
 *   dsh-chatgpt-siwc status
 *   dsh-chatgpt-siwc models
 *   dsh-chatgpt-siwc logout [--purge]
 *   dsh-chatgpt-siwc help
 *
 * Every command accepts `--lang zh|en`; without it the language follows
 * `LC_ALL` / `LC_MESSAGES` / `LANG` (`zh_*` → Simplified Chinese), else
 * English. Only human lines are translated: JSON, error codes, model slugs
 * and URLs are printed as-is.
 *
 * `status` prints the token-free public view of the active account;
 * tokens are never printed by any command.
 *
 * @module dsh-chatgpt-siwc/bin
 */
import { filterVisibleCatalogModels, mergeCatalogModels } from 'siwc-core/catalog';
import { DEFAULT_AGENT_NAME_HINT } from 'siwc-core/constants';
import { localizeError, SiwcError } from 'siwc-core/errors';
import { cliText, localizeReporterLine, resolveCliLanguage, usageLines } from "./locales/cli.js";
import { ensureAccessToken, fetchModels, login, logout, modelCatalogEndpoint } from "./oauth.js";
import { AccountsStore, isSignedIn, planGranted, publicView } from "./store.js";
import { doctorReport } from "./doctor.js";
import { discoverSiwc } from "./discover.js";
const language = resolveCliLanguage(process.argv.slice(2), process.env);
const locale = language.locale;
const reporter = {
    line: (text) => console.log(localizeReporterLine(text, locale)),
};
function flagValue(args, flag) {
    const at = args.indexOf(flag);
    return at >= 0 ? args[at + 1] : undefined;
}
function printUsage(write) {
    for (const line of usageLines(locale))
        write(line);
}
async function main(argv) {
    if (language.invalid !== undefined) {
        console.error(cliText('badLang', locale, { value: language.invalid }));
        printUsage(line => console.error(line));
        process.exitCode = 1;
        return;
    }
    const [command, ...rest] = argv;
    const store = new AccountsStore(flagValue(rest, '--store'));
    switch (command) {
        case 'login': {
            // Reuse the registration this host already holds (the official devkit
            // does the same); only --new or an empty store registers another app.
            const reuse = rest.includes('--new') ? undefined : (await store.active().catch(() => undefined))?.client_id;
            const result = await login({
                store,
                agentNameHint: flagValue(rest, '--name') ?? DEFAULT_AGENT_NAME_HINT,
                clientId: flagValue(rest, '--client-id') ?? reuse,
                openBrowser: !rest.includes('--no-browser'),
                reporter,
            });
            console.log(JSON.stringify(publicView(result.account), null, 2));
            console.log(cliText(result.planGranted ? 'loginPlanGranted' : 'loginPlanNotGranted', locale));
            if (result.firstRegistration) {
                console.log(cliText('firstSignIn', locale));
            }
            break;
        }
        case 'status': {
            const active = await store.active();
            if (!isSignedIn(active)) {
                console.log(cliText('notSignedIn', locale));
                break;
            }
            console.log(JSON.stringify(publicView(active), null, 2));
            console.log(cliText(planGranted(active) ? 'statusPlanGranted' : 'statusPlanNotGranted', locale));
            break;
        }
        case 'models': {
            const { account, accessToken } = await ensureAccessToken(store);
            const fetched = await fetchModels(accessToken);
            // Never cache an empty catalog over non-empty last-good rows.
            const keepLastGood = fetched.models.length === 0 && (account.models?.length ?? 0) > 0;
            const models = keepLastGood ? account.models : mergeCatalogModels(account.models, fetched.models);
            if (!keepLastGood)
                await store.saveModels(account, modelCatalogEndpoint(), models, { etag: fetched.etag });
            for (const model of filterVisibleCatalogModels(models))
                console.log(`${model.slug}	${model.displayName}	${model.reasoningEfforts?.join(',') ?? '-'}`);
            break;
        }
        case 'logout': {
            const result = await logout(store, { purge: rest.includes('--purge') });
            console.log(!result.revoked
                ? cliText('signedOutLocal', locale)
                : result.email
                    ? cliText('signedOutRevokedEmail', locale, { email: result.email })
                    : cliText('signedOutRevoked', locale));
            break;
        }
        case 'doctor': {
            console.log(JSON.stringify(await doctorReport(store), null, 2));
            break;
        }
        case 'discover': {
            const report = await discoverSiwc({
                store,
                refresh: rest.includes('--refresh'),
                lang: locale,
            });
            if (rest.includes('--json')) {
                console.log(JSON.stringify(report, null, 2));
                break;
            }
            console.log(report.summary[locale]);
            console.log(cliText('discoverPlugin', locale, {
                name: report.plugin.name,
                version: report.plugin.version,
                provider: report.plugin.provider,
            }));
            console.log(cliText('discoverAuth', locale, {
                signedIn: cliText(report.auth.signedIn ? 'discoverYes' : 'discoverNo', locale),
                planGranted: cliText(report.auth.planGranted ? 'discoverYes' : 'discoverNo', locale),
                count: report.auth.accountsCount,
            }));
            console.log(cliText('discoverModels', locale, {
                count: report.models.count,
                source: report.models.source,
            }));
            for (const model of report.models.items) {
                console.log(`  ${model.slug}\t${model.displayName}\t${model.efforts.join(',') || '-'}`);
            }
            console.log(cliText('discoverStore', locale, { path: report.auth.storePath }));
            console.log(cliText('discoverCallback', locale, {
                port: report.diagnostics.preferredCallbackPort,
                state: cliText(report.diagnostics.preferredCallbackPortFree ? 'discoverPortFree' : 'discoverPortBusy', locale),
            }));
            break;
        }
        case 'help':
        case '--help':
        case '-h': {
            printUsage(line => console.log(line));
            break;
        }
        default: {
            printUsage(line => console.error(line));
            process.exitCode = 1;
        }
    }
}
main(language.args).catch((err) => {
    if (err instanceof SiwcError) {
        console.error(`${err.code}: ${localizeError(err, locale)}`);
    }
    else {
        console.error(localizeError(err instanceof Error ? err : String(err), locale));
    }
    process.exitCode = 1;
});
//# sourceMappingURL=bin.js.map