const ROOT = 'https://api.github.com';
const API_VERSION = '2022-11-28';
const MAX_PAGES = 20;

export class GitHubChannel {
  constructor({ repo, issueNumber, token, fetchImpl = globalThis.fetch }) {
    if (!token) throw new Error('TOKEN_REQUIRED');
    this.base = ROOT + '/repos/' + repo;
    this.issueNumber = issueNumber;
    this.token = token;
    this.fetchImpl = fetchImpl;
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
    const comments = [];
    for (let page = 1; page <= MAX_PAGES; page++) {
      const { data, link } = await this.request('GET', '/issues/' + this.issueNumber + '/comments?per_page=100&page=' + page);
      if (!Array.isArray(data)) throw new Error('GITHUB_RESPONSE_INVALID');
      comments.push(...data);
      if (!/rel="next"/.test(link)) return comments;
    }
    throw new Error('COMMENT_HISTORY_LIMIT_REACHED');
  }

  async postComment(body) {
    const { data } = await this.request('POST', '/issues/' + this.issueNumber + '/comments', { body });
    return data.id;
  }
}
