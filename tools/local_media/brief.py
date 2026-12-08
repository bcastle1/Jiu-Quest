"""Optional local Kimi (or another pinned local model) shot-brief request."""
import json
from urllib.error import HTTPError
from urllib.request import HTTPRedirectHandler, ProxyHandler, Request, build_opener
from .config import admitted, loopback_url


class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


def make_brief(cfg, topic):
    if not isinstance(topic, str) or not 1 <= len(topic) <= 4000:
        raise ValueError('topic_required_maximum_4000_characters')
    model = cfg.get('local_model')
    if not model:
        raise ValueError('missing_local_model: configure a verified local Kimi or PAC model; cloud fallback is disabled')
    base = loopback_url(model['url'])
    if not admitted({'admission_file': model.get('admission_file', '')}, resource='jiuquest-local-model'):
        raise ValueError('local_model_capacity_reservation_required')
    body = {'model': model['model'], 'stream': False, 'max_tokens': 800,
            'messages': [
                {'role': 'system', 'content': 'Write a short JiuQuest video shot brief. Separate source-preserving coach instruction from generated quest atmosphere. Do not invent biomechanics, verified movement, completed renders or tool calls. Output plain text with a coach lesson brief and one noninstructional five-second intro prompt.'},
                {'role': 'user', 'content': topic}]}
    request = Request(base + '/chat/completions', data=json.dumps(body).encode(),
                      headers={'Content-Type': 'application/json'}, method='POST')
    # No SDK, proxy, redirects, prompt expansion or provider fallback.
    opener = build_opener(ProxyHandler({}), NoRedirect())
    try:
        with opener.open(request, timeout=90) as response:
            raw = response.read(65537)
    except HTTPError as exc:
        raise ValueError('local_model_http_' + str(exc.code)) from exc
    if len(raw) > 65536:
        raise ValueError('local_model_response_too_large')
    payload = json.loads(raw)
    content = payload['choices'][0]['message']['content']
    if not isinstance(content, str) or not content.strip():
        raise ValueError('local_model_returned_no_brief')
    return {'shot_brief': content, 'provider': 'local', 'model': model['model'],
            'revision': model['revision'], 'local_only': True, 'coach_review_required': True}
