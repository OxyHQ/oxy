/**
 * Fails when a GitHub Actions workflow (or composite action) of this repository pulls an image from Docker Hub
 * anonymously. Docker Hub rate-limits anonymous pulls (429) and its runner login fails on its own days, and either
 * stopped CI and deploys across Oxy on 2026-12-16. Images come from a registry without anonymous pull limits:
 * ECR Public (`public.ecr.aws/docker/library/<name>` for official images), Google's Docker Hub mirror
 * (`mirror.gcr.io/<path>`), GHCR, or our own ECR. An image builder is `OxyHQ/oxy/.github/actions/buildx`.
 *
 * Checked: `jobs.*.services.*.image` (unless the service names `credentials`), `jobs.*.container` (string or
 * `image`, unless it names `credentials`), `uses: docker://…`, `docker/setup-buildx-action` without a
 * `driver-opts: image=…` that is not Docker Hub (an expression is the caller's choice and passes), and in `run:` scripts `docker pull <ref>` and
 * `--driver-opt image=<ref>` with a literal reference. A reference built from an expression or a shell variable is
 * the job's own image and is not judged.
 *
 * Usage: bun check.ts [repository root]   (exit 1 with one line per finding)
 */

import { readdirSync, existsSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';

const DOCKER_HUB_HOSTS = new Set([
  'docker.io',
  'index.docker.io',
  'registry-1.docker.io',
  'registry.hub.docker.com',
]);

/** Whether an image reference resolves to Docker Hub. `null` when it is dynamic and cannot be judged. */
export function isDockerHub(reference: string): boolean | null {
  const ref = reference.trim().replace(/^docker:\/\//, '');
  if (ref === '' || ref.includes('${{') || ref.includes('$')) return null;
  const slash = ref.indexOf('/');
  if (slash === -1) return true; // `postgres:17-alpine` is docker.io/library/postgres
  const first = ref.slice(0, slash);
  const isHost = first.includes('.') || first.includes(':') || first === 'localhost';
  if (!isHost) return true; // `postgis/postgis` is docker.io/postgis/postgis
  return DOCKER_HUB_HOSTS.has(first.toLowerCase());
}

type Yaml = Record<string, unknown>;

const asObject = (value: unknown): Yaml | null =>
  value && typeof value === 'object' && !Array.isArray(value) ? (value as Yaml) : null;

function checkRef(reference: unknown, where: string, out: string[]) {
  if (typeof reference !== 'string') return;
  if (isDockerHub(reference) === true)
    out.push(`${where}: "${reference}" is pulled from Docker Hub anonymously`);
}

const PULL = /\bdocker\s+pull\s+(?:--?[a-z-]+(?:[= ]\S+)?\s+)*([^\s'"]+)/g;
const DRIVER_OPT = /--driver-opt[= ]["']?image=([^\s'"]+)/g;

function checkSteps(steps: unknown, where: string, out: string[]) {
  if (!Array.isArray(steps)) return;
  steps.forEach((raw, index) => {
    const step = asObject(raw);
    if (!step) return;
    const at = `${where}.steps[${index}]${typeof step.name === 'string' ? ` (${step.name})` : ''}`;
    const uses = typeof step.uses === 'string' ? step.uses : '';
    if (uses.startsWith('docker://')) checkRef(uses, at, out);
    if (uses.startsWith('docker/setup-buildx-action@')) {
      const opts = asObject(step.with)?.['driver-opts'];
      const image =
        typeof opts === 'string' ? /(?:^|[\s,])image=([^\s,]+)/.exec(opts)?.[1] : undefined;
      if (!image || isDockerHub(image) === true)
        out.push(
          `${at}: docker/setup-buildx-action boots moby/buildkit from Docker Hub; use OxyHQ/oxy/.github/actions/buildx`,
        );
    }
    if (typeof step.run === 'string') {
      for (const match of step.run.matchAll(PULL)) checkRef(match[1], `${at} docker pull`, out);
      for (const match of step.run.matchAll(DRIVER_OPT))
        checkRef(match[1], `${at} --driver-opt`, out);
    }
  });
}

export function findings(file: string, text: string): string[] {
  const out: string[] = [];
  const doc = asObject(Bun.YAML.parse(text));
  if (!doc) return out;
  for (const [name, rawJob] of Object.entries(asObject(doc.jobs) ?? {})) {
    const job = asObject(rawJob);
    if (!job) continue;
    const where = `${file} jobs.${name}`;
    for (const [service, rawService] of Object.entries(asObject(job.services) ?? {})) {
      const svc = asObject(rawService);
      if (svc && !svc.credentials) checkRef(svc.image, `${where}.services.${service}`, out);
    }
    if (typeof job.container === 'string') checkRef(job.container, `${where}.container`, out);
    const container = asObject(job.container);
    if (container && !container.credentials) checkRef(container.image, `${where}.container`, out);
    checkSteps(job.steps, where, out);
  }
  checkSteps(asObject(doc.runs)?.steps, `${file} runs`, out);
  return out;
}

function files(root: string): string[] {
  const found: string[] = [];
  const workflows = join(root, '.github/workflows');
  if (existsSync(workflows))
    for (const f of readdirSync(workflows)) if (/\.ya?ml$/.test(f)) found.push(join(workflows, f));
  const actions = join(root, '.github/actions');
  if (existsSync(actions))
    for (const dir of readdirSync(actions, { withFileTypes: true }))
      for (const f of ['action.yml', 'action.yaml'])
        if (dir.isDirectory() && existsSync(join(actions, dir.name, f)))
          found.push(join(actions, dir.name, f));
  return found.sort();
}

if (import.meta.main) {
  const root = process.argv[2] ?? process.cwd();
  const all = files(root).flatMap((file) =>
    findings(relative(root, file), readFileSync(file, 'utf8')),
  );
  if (all.length > 0) {
    console.error(`Docker Hub anonymous pulls (${all.length}):`);
    for (const line of all) console.error(`  - ${line}`);
    console.error(
      'Pull from public.ecr.aws/docker/library/<name>, mirror.gcr.io/<path>, GHCR or ECR instead; build with OxyHQ/oxy/.github/actions/buildx.',
    );
    process.exit(1);
  }
  console.log(`No Docker Hub anonymous pulls in ${files(root).length} workflow files.`);
}
