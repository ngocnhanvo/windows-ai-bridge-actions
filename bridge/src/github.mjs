const ROOT = 'https://api.github.com';
const API_VERSION = '2022-11-28';
const MAX_PAGES = 4;
// One extra minute beyond protocol TTL absorbs small host/GitHub clock skew.
const BOOTSTRAP_LOOKBACK_MS = 16 * 60 * 1000;

export class GitHubChannel {
  constructor({ repo, issueNumber, token, fetchImpl = globalThis.fetch, now = () => Date.now() }) {
    if (!token) throw new Error('TOKEN_REQUIRED');
    this.base = ROOT + '/repos/' + repo;
    this.issueNumber = issueNumber;
    this.token = token;
    this.fetchImpl = fetchImpl;
    // Commands cannot live more than 15 minutes. On restart, only the recent
    // window can contain actionable work; old Issue history must never delay UI.
    this.since = new Date(now() - BOOTSTRAP_LOOKBACK_MS).toISOString();
  }

  async request(method, path, payload) {
    const response = await this.fetchImpl(this.base + path, {
      method, redirect: 'error', signal: AbortSignal.timeout(15000),
      headers: {
        Authorization: 'Bearer ' + this.token,
        Accept: 'application/vnd.github+json',
        'X-GitHub-Api-Version': API_VERSION,
        'User-Agent': 'windows-ai-bridge-v0.1',
        ...(payload ? { 'Content-Type': 'application/json' } : {})
      },
      ...(payload ? { body: JSON.stringify(payload) } : {})
    });
    if (!response.ok) throw new Error('GITHUB_HTTP_' + response.status);
    return { data: await response.json(), link: response.headers.get('link') || '' };
  }

  async listComments() {
    const fresh = [];
    const since = '&since=' + encodeURIComponent(this.since);
    for (let page = 1; page <= MAX_PAGES; page++) {
      const { data, link } = await this.request('GET', '/issues/' + this.issueNumber + '/comments?per_page=100&page=' + page + since);
      if (!Array.isArray(data)) throw new Error('GITHUB_RESPONSE_INVALID');
      fresh.push(...data);
      if (!/rel="next"/.test(link)) break;
      if (page === MAX_PAGES) throw new Error('RECENT_COMMENT_WINDOW_LIMIT_REACHED');
    }
    fresh.sort((a,b)=>(a.id??0)-(b.id??0));
    const stamps = fresh.map(c => c.updated_at || c.created_at).filter(Boolean).sort();
    if (stamps.length) this.since = stamps.at(-1);
    return fresh;
  }

  async postComment(body) {
    const { data } = await this.request('POST', '/issues/' + this.issueNumber + '/comments', { body });
    return data.id;
  }

  async replaceComment(commentId, body) {
    if (!Number.isSafeInteger(commentId) || commentId <= 0) throw new Error('BAD_COMMENT_ID');
    const { data } = await this.request('PATCH', '/issues/comments/' + commentId, { body });
    return data.id;
  }
}
