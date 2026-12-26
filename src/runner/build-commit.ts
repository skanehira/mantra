const commitIdPattern = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;

const raw: string = typeof __MANTRA_BUILD_COMMIT__ === "string" ? __MANTRA_BUILD_COMMIT__ : "";

export const buildCommit: string | null = commitIdPattern.test(raw) ? raw : null;
