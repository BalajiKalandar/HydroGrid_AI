from fastapi import FastAPI
app = FastAPI(title="HydroGrid Intelligence")
@app.get("/health")
def health():
    return {"status": "ok", "service": "intelligence", "mode": "synthetic"}
