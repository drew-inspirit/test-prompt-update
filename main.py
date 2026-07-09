"""
Brick Street Bets — FastAPI backend
===================================
Serves the LEGO-themed Meme Stock Investigator:
  * Sentiment dashboard + hot-stocks leaderboard from the pre-labeled WSB data
  * Live sentiment classifier (meme_stock_classifier.py, powered by Replit AI
    Integrations for OpenAI — no user API key required)
  * Stock explorer with live prices/history (stock_data.py via yfinance)

All bundled files are loaded through model_setup.paths, never by raw path.
"""
import os
import math
import functools

from fastapi import FastAPI, HTTPException
from fastapi.responses import JSONResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel
from openai import OpenAI

import model_setup
import meme_stock_classifier as msc
import stock_data as sd

app = FastAPI(title="Brick Street Bets")


# ----------------------------------------------------------------------------
# OpenAI client via Replit AI Integrations (no personal API key needed).
# The classifier uses model gpt-5.4-mini, which is supported by the integration.
# ----------------------------------------------------------------------------
def get_openai_client():
    base_url = os.environ.get("AI_INTEGRATIONS_OPENAI_BASE_URL")
    api_key = os.environ.get("AI_INTEGRATIONS_OPENAI_API_KEY")
    if not base_url or not api_key:
        return None
    return OpenAI(api_key=api_key, base_url=base_url)


def _clean(obj):
    """Recursively replace NaN/inf with None so responses are valid JSON."""
    if isinstance(obj, dict):
        return {k: _clean(v) for k, v in obj.items()}
    if isinstance(obj, list):
        return [_clean(v) for v in obj]
    if isinstance(obj, float) and (math.isnan(obj) or math.isinf(obj)):
        return None
    return obj


# ----------------------------------------------------------------------------
# Data loaded once at startup from the bundled CSVs.
# ----------------------------------------------------------------------------
@functools.lru_cache(maxsize=1)
def labeled_df():
    return msc.load_labeled_data()


@functools.lru_cache(maxsize=1)
def snapshot_df():
    return sd.load_ticker_prices()


def _post_record(row):
    return {
        "post_id": row.get("post_id"),
        "title": row.get("title"),
        "flair": row.get("flair"),
        "score": int(row["score"]) if row.get("score") == row.get("score") else 0,
        "num_comments": int(row["num_comments"]) if row.get("num_comments") == row.get("num_comments") else 0,
        "upvote_ratio": row.get("upvote_ratio"),
        "url": row.get("url"),
        "ticker": row.get("ticker") if row.get("ticker") == row.get("ticker") else None,
        "sentiment": row.get("sentiment"),
        "classification_method": row.get("classification_method"),
    }


@app.get("/api/overview")
def overview():
    df = labeled_df()
    summary = msc.get_sentiment_summary(df)
    tickers = msc.get_top_tickers(df, n=15)
    top = tickers.to_dict(orient="records") if not tickers.empty else []
    return JSONResponse(_clean({"summary": summary, "top_tickers": top}))


@app.get("/api/posts")
def posts(sentiment: str = "", flair: str = "", q: str = "", limit: int = 30):
    df = labeled_df().copy()
    if sentiment:
        df = df[df["sentiment"].str.lower() == sentiment.lower()]
    if flair:
        df = df[df["flair"].astype(str).str.lower() == flair.lower()]
    if q:
        df = df[df["title"].astype(str).str.contains(q, case=False, na=False)]
    df = df.sort_values("score", ascending=False).head(max(1, min(limit, 144)))
    records = [_post_record(r) for _, r in df.iterrows()]
    return JSONResponse(_clean({"count": len(records), "posts": records}))


@app.get("/api/examples")
def examples():
    """A curated set of real posts (across sentiments/flairs) for one-click demos."""
    df = labeled_df()
    picks = []
    seen = set()
    for sent in ("Positive", "Negative", "Neutral"):
        sub = df[df["sentiment"] == sent].sort_values("score", ascending=False)
        for _, r in sub.iterrows():
            title = str(r.get("title", "")).strip()
            if not title or title in seen:
                continue
            seen.add(title)
            picks.append({
                "title": title,
                "flair": r.get("flair") if r.get("flair") == r.get("flair") else None,
                "expected": sent,
            })
            if len([p for p in picks if p["expected"] == sent]) >= 3:
                break
    return JSONResponse(_clean({"examples": picks}))


class ClassifyRequest(BaseModel):
    text: str
    flair: str | None = None


@app.post("/api/classify")
def classify(req: ClassifyRequest):
    text = (req.text or "").strip()
    if not text:
        raise HTTPException(status_code=400, detail="Post text is required.")

    flair = req.flair or None
    # Rules-based flairs (Gain/Loss) need no LLM call.
    if flair in msc.FLAIR_LABEL_MAP:
        result = msc.classify_post(text, flair=flair)
        return JSONResponse(_clean(result))

    client = get_openai_client()
    if client is None:
        raise HTTPException(
            status_code=503,
            detail="AI classifier is not connected yet. Connect the OpenAI "
                   "integration to enable live LLM classification.",
        )
    try:
        result = msc.classify_post(text, flair=flair, client=client)
    except Exception as e:  # surface failures explicitly
        raise HTTPException(status_code=502, detail=f"Classification failed: {e}")
    return JSONResponse(_clean(result))


@app.get("/api/ticker-prices")
def ticker_prices():
    df = snapshot_df()
    return JSONResponse(_clean({"tickers": df.to_dict(orient="records")}))


@app.get("/api/stock/{ticker}")
def stock(ticker: str, period: str = "6mo"):
    ticker = ticker.strip().upper()
    if not ticker:
        raise HTTPException(status_code=400, detail="Ticker is required.")

    info = sd.get_stock_info(ticker)
    hist = sd.get_price_history(ticker, period=period)
    history = []
    if not hist.empty:
        for idx, row in hist.iterrows():
            history.append({
                "date": idx.strftime("%Y-%m-%d"),
                "close": round(float(row["Close"]), 2),
                "volume": int(row["Volume"]) if "Volume" in row and row["Volume"] == row["Volume"] else 0,
            })

    # Fall back to the bundled snapshot if the live lookup returned nothing.
    if info.get("error") or not info.get("current_price"):
        snap = snapshot_df()
        match = snap[snap["ticker"].str.upper() == ticker]
        if not match.empty:
            r = match.iloc[0]
            info.update({
                "name": r["name"],
                "current_price": float(r["current_price"]),
                "price_change_pct": float(r["price_change_pct"]),
                "market_cap": r["market_cap"],
                "week_52_high": r["week_52_high"],
                "week_52_low": r["week_52_low"],
                "sector": r["sector"],
                "error": None,
                "source": "snapshot",
            })
    else:
        info["source"] = "live"

    return JSONResponse(_clean({"info": info, "history": history}))


# ----------------------------------------------------------------------------
# Static frontend (served by the same process — single production service).
# Mounted last so /api routes take precedence.
# ----------------------------------------------------------------------------
app.mount("/", StaticFiles(directory="static", html=True), name="static")


if __name__ == "__main__":
    import uvicorn
    port = int(os.environ.get("PORT", "5000"))
    uvicorn.run("main:app", host="0.0.0.0", port=port)
