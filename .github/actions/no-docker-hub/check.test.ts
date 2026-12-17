/** The Docker Hub guard (check.ts): what it refuses, what it lets through. */
import { describe, expect, it } from 'bun:test';
import { applyAllowances, findings, isDockerHub } from './check';

describe('isDockerHub', () => {
  it('reads an unqualified or docker.io reference as Docker Hub', () => {
    for (const ref of [
      'postgres:17-alpine',
      'postgis/postgis:17-3.5',
      'docker.io/library/redis:7',
      'index.docker.io/moby/buildkit',
      'registry-1.docker.io/x/y',
      'docker://alpine:3',
    ])
      expect(isDockerHub(ref)).toBe(true);
  });

  it('reads another registry as not Docker Hub', () => {
    for (const ref of [
      'public.ecr.aws/docker/library/postgres:17-alpine',
      'mirror.gcr.io/postgis/postgis:17-3.5',
      'ghcr.io/oxyhq/x:1',
      '237343248947.dkr.ecr.us-west-2.amazonaws.com/allo:abc',
      'localhost:5000/x',
    ])
      expect(isDockerHub(ref)).toBe(false);
  });

  it('does not judge a reference built from an expression or a variable', () => {
    expect(isDockerHub('${{ steps.x.outputs.image }}')).toBeNull();
    expect(isDockerHub('$IMAGE')).toBeNull();
  });
});

describe('findings', () => {
  it('refuses Docker Hub service and container images, following anchors', () => {
    const out = findings(
      'ci.yml',
      `
jobs:
  a:
    runs-on: ubuntu-latest
    services: &svc
      postgres:
        image: postgres:17-alpine
    container: node:22
    steps: []
  b:
    runs-on: ubuntu-latest
    services: *svc
    container:
      image: postgis/postgis:17-3.5
    steps: []
`,
    );
    expect(out).toHaveLength(4);
    expect(out.join('\n')).toContain('jobs.b.services.postgres');
  });

  it('lets a mirror, ECR Public, an expression, or credentials through', () => {
    expect(
      findings(
        'ci.yml',
        `
jobs:
  a:
    runs-on: ubuntu-latest
    services:
      postgres:
        image: public.ecr.aws/docker/library/postgres:17-alpine
      postgis:
        image: mirror.gcr.io/postgis/postgis:17-3.5
      mine:
        image: \${{ needs.build.outputs.image }}
      authed:
        image: postgres:17
        credentials:
          username: \${{ secrets.U }}
          password: \${{ secrets.P }}
    steps: []
`,
      ),
    ).toEqual([]);
  });

  it('refuses a bare setup-buildx-action, a docker:// action, docker pull and --driver-opt from Docker Hub', () => {
    const out = findings(
      'deploy.yml',
      `
jobs:
  a:
    runs-on: ubuntu-latest
    steps:
      - uses: docker/setup-buildx-action@v4
      - uses: docker/setup-buildx-action@v4
        with:
          driver-opts: image=mirror.gcr.io/moby/buildkit:v0.33.1
      - uses: docker://alpine:3
      - run: |
          docker pull redis:7
          docker pull public.ecr.aws/docker/library/redis:7
          docker buildx create --driver-opt image=moby/buildkit:v0.33.1
          docker run --rm "$IMAGE"
`,
    );
    expect(out).toHaveLength(4);
    expect(out[0]).toContain('setup-buildx-action');
    expect(out.join('\n')).toContain('"redis:7"');
    expect(out.join('\n')).toContain('"moby/buildkit:v0.33.1"');
  });

  it('checks a composite action', () => {
    expect(
      findings(
        'action.yml',
        'runs:\n  using: composite\n  steps:\n    - uses: docker/setup-buildx-action@v4\n',
      ),
    ).toHaveLength(1);
  });
});

describe('applyAllowances', () => {
  it('excuses a listed finding and names an entry that excuses nothing or gives no reason', () => {
    const found = [
      'a.yml jobs.x.steps[2]: boots moby/buildkit',
      'b.yml jobs.y.services.pg: "postgres"',
    ];
    const { left, stale } = applyAllowances(found, [
      { where: 'a.yml jobs.x.steps[2]', why: 'frozen evidence' },
      { where: 'c.yml jobs.z', why: 'gone' },
      { where: 'b.yml jobs.y.services.pg', why: ' ' },
    ]);
    expect(left).toEqual([]);
    expect(stale.map((entry) => entry.where)).toEqual(['c.yml jobs.z', 'b.yml jobs.y.services.pg']);
  });
});
