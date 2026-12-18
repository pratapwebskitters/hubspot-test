// Run from the repository with Node 24 and a signed-in HubSpot CLI.
// The default is read-only. --publish enables creation and publication.
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { setTimeout as wait } from "node:timers/promises";

process.chdir(fileURLToPath(new URL("../", import.meta.url)));
const account = "247346396";
const origin = "https://247346396.hs-sites-na2.com";
const backend = "https://pmorix-api-production.up.railway.app/api";
const site = "/cms/v3/pages/site-pages";
const publish = process.argv.includes("--publish");
const pages = [
  [
    "suite-hub",
    "Services and workshops",
    "landing-suite",
    ["suite-quote", "suite-event", "suite-booking"],
  ],
  ["resource-portal", "Resource portal", "gated-portal", ["suite-library"]],
];
function cli(...args) {
  let output;
  try {
    output = execFileSync("hs", [...args, "--account", account, "--json"], {
      encoding: "utf8",
      maxBuffer: 16 * 1024 * 1024,
      timeout: 60000,
    });
  } catch (err) {
    if (String(err.stdout).includes("MISSING_SCOPES"))
      throw Error(
        "HubSpot CLI lacks Pages permissions for " +
          args[1] +
          ". Use a CMS-authorized connection and rerun to verify.",
      );
    throw err;
  }
  return output.trim() ? JSON.parse(output) : {};
}
async function tokenApi(path, method = "GET", data) {
  const response = await fetch("https://api.hubapi.com" + path, {
    method,
    signal: AbortSignal.timeout(30000),
    redirect: "error",
    headers: {
      Authorization: "Bearer " + process.env.PRIVATE_APP_ACCESS_TOKEN,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(data),
  });
  if (!response.ok)
    throw Object.assign(
      new Error(method + " " + path + " HTTP " + response.status),
      { status: response.status },
    );
  return response.status === 204 ? {} : response.json();
}
let api = tokenApi;
async function inventory(path) {
  const rows = [];
  let after;
  do {
    const page = await api(
      path +
        "?limit=100" +
        (after ? "&after=" + encodeURIComponent(after) : ""),
    );
    rows.push(...page.results);
    after = page.paging?.next?.after;
  } while (after);
  return rows;
}
async function main() {
  if (!process.env.PRIVATE_APP_ACCESS_TOKEN)
    process.loadEnvFile("proxy-server/.env");
  if (!process.env.PRIVATE_APP_ACCESS_TOKEN)
    throw Error("Missing private app token");
  const info = await tokenApi("/account-info/v3/details");
  if (String(info.portalId) !== account) throw Error("Wrong token portal");
  const app = cli("project", "app-install-status");
  if (String(app.accountId) !== account || app.appUid !== "cms_crm_suite")
    throw Error("Unexpected app or account");
  if (!app.isInstalled || !app.isInstalledWithCurrentScopes) {
    console.log(
      "Authorize static app: https://app.hubspot.com/static-token/" +
        account +
        "/authorize?appId=" +
        app.appId,
    );
    process.exitCode = 1;
    return;
  }
  console.log(app.appUid, "installed with current scopes in", account);
  const read = (file) =>
    JSON.parse(readFileSync("src/cms/" + file + ".json", "utf8"));
  if (
    read("theme").api_base_url !== backend ||
    read("fields").find((f) => f.name === "api_base_url")?.default !== backend
  )
    throw Error("Unexpected theme API default");
  const health = await fetch(backend + "/health", {
    signal: AbortSignal.timeout(15000),
  });
  if (!health.ok || !(await health.json()).configured)
    throw Error("Railway unavailable");
  try {
    await tokenApi(site + "?limit=1");
  } catch (error) {
    if (error.status !== 403) throw error;
    console.log(
      "Token lacks Pages access. Using authenticated hs api for account",
      account,
    );
    api = (path, method = "GET", data) =>
      cli(
        "api",
        path,
        "-X",
        method,
        ...(data ? ["--data", JSON.stringify(data)] : []),
      );
  }
  const sites = await inventory(site);
  const landing = await inventory("/cms/v3/pages/landing-pages");
  for (const [slug, title, template, markers] of pages) {
    const url = origin + "/" + slug;
    const templatePath = "cms-crm-suite/templates/" + template + ".html";
    const name = "Pmorix | " + title;
    const matches = sites.filter((p) => p.slug === slug);
    let page = matches[0];
    if (
      matches.length > 1 ||
      landing.some((p) => p.slug === slug) ||
      (page &&
        (page.templatePath !== templatePath ||
          page.name !== name ||
          (page.url && page.url !== url)))
    )
      throw Error("Conflicting page at " + slug);
    console.log(slug, page?.state || "new", templatePath);
    if (!publish && (!page || page.state === "DRAFT")) continue;
    if (!page) {
      const probe = await fetch(url, {
        method: "GET",
        redirect: "manual",
        signal: AbortSignal.timeout(15000),
      });
      if (probe.status !== 404) throw Error("Unexpected existing route " + url);
      page = await api(site, "POST", {
        name,
        htmlTitle: name,
        slug,
        templatePath,
        language: "en",
        state: "DRAFT",
      });
    }
    if (
      !page.id ||
      page.slug !== slug ||
      page.templatePath !== templatePath ||
      (page.url && page.url !== url)
    )
      throw Error("Unexpected draft for " + slug);
    if (publish && page.state === "DRAFT")
      await api(site + "/" + page.id, "PATCH", { state: "PUBLISHED" });
    for (let i = 0; i < 10; i++) {
      const res = await fetch(url, {
        redirect: "manual",
        signal: AbortSignal.timeout(15000),
      });
      const html = await res.text();
      if (
        res.status === 200 &&
        html.includes(backend) &&
        markers.every((m) => html.includes(m))
      ) {
        console.log("Live", url);
        break;
      }
      if (i === 9) throw Error("Verify " + url + " (HTTP " + res.status + ")");
      await wait(2500);
    }
  }
}
main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
