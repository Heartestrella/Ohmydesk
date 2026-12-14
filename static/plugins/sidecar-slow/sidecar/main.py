import time
from sidecar_rt import serve

def slow(ctx, params):
    time.sleep(5)
    return {"slept": 5}

def ping(ctx, params):
    return {"pong": True}

serve({"slow": slow, "ping": ping})
