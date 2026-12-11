#!/usr/bin/python3
import json, sys
assert sys.argv[1:] == ['app-server', '--listen', 'stdio://']
for line in sys.stdin:
    request = json.loads(line)
    method = request['method']
    if method == 'initialize':
        assert request['params']['capabilities']['experimentalApi']
        result = {}
    elif method == 'initialized':
        continue
    elif method == 'account/read':
        assert request['params'] == {'refreshToken': False}
        result = {'account': {'type': 'chatgpt', 'email': 'agent@example.test', 'planType': 'plus'}}
    elif method == 'account/rateLimits/read':
        result = {'rateLimitsByLimitId': {'codex': {'primary': {
            'windowDurationMins': 300, 'usedPercent': 37, 'resetsAt': 1800000000}}}}
    else:
        raise AssertionError(method)
    print(json.dumps({'id': request['id'], 'result': result}), flush=True)
