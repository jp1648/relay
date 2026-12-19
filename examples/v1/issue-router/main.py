import json
import sys
from routing import route

payload = json.load(sys.stdin)
print(json.dumps({"team": route(payload["issue"])}))
