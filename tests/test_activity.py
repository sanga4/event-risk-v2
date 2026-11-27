"""Meaningful leakage, coverage, durability and API regression tests; fixtures are synthetic."""
import json
import time

import duckdb
import pytest
from fastapi import FastAPI,Depends,HTTPException,Header
from fastapi.testclient import TestClient

from activity.core import normalize_trade,build_episodes,label_episode,PriceSeries,FEATURE_VERSION,FEATURES
from activity.models import temporal_split,train,score,make_dataset
from activity.store import Store,SCHEMA
from activity.stream import BookStream
from activity.venues import backfill_market,discover
from activity.api import install


def trade(i,ts,price=.2,wallet="a",size=10):
    return normalize_trade(dict(id=str(i),timestamp=ts,price=price,size=size,side="BUY",token_id="yes",wallet=wallet),"polymarket","m","c")


def test_token_and_outcome_identity_preserved():
    a=trade(1,100)
    b=normalize_trade(dict(timestamp=100,price=.8,size=10,side="BUY",token_id="no",wallet="a"),"polymarket","m")
    assert a["asset_id"]=="yes" and b["asset_id"]=="no" and a["trade_id"]!=b["trade_id"]


@pytest.mark.parametrize("price,size",[(0,10),(1,10),(.5,0),(.5,float("nan"))])
def test_bad_execution_rejected(price,size):
    with pytest.raises(ValueError):trade(1,100,price=price,size=size)


def test_future_trades_never_change_prior_features():
    past=[trade(i,10000+i*60) for i in range(30)]
    first=build_episodes(past,now=20000)
    extended=build_episodes(past+[trade(100,30000,price=.95,size=100000)],now=40000)
    assert [r["features"] for r in first]==[r["features"] for r in extended[:len(first)]]


def test_future_book_not_available_and_fills_form_one_episode():
    ts=12000
    book=dict(venue="polymarket",market_id="m",asset_id="yes",ts=ts+10,bids=[[.1,100]],asks=[[.2,100]])
    episodes=build_episodes([trade(1,ts),trade(2,ts+2)],books=[book],now=ts+120)
    assert len(episodes)==1 and episodes[0]["n_fills"]==2
    assert episodes[0]["features"]["book_available"]==0


def test_depth_uses_pretrade_book():
    book=dict(venue="polymarket",market_id="m",asset_id="yes",ts=11999,bids=[[.1,100]],asks=[[.2,100]])
    e=build_episodes([trade(1,12000)],books=[book],now=13000)[0]
    assert e["features"]["book_available"]==1
    assert e["features"]["depth_fraction"]==pytest.approx(.1)


def test_missing_future_prices_unlabelled_not_negative():
    e=build_episodes([trade(1,12000)],now=13000)[0]
    assert label_episode(e,[],30000)["label"] is None
    assert label_episode(e,[],13000)["reason"]=="horizon_not_mature"


def test_label_requires_continuation_and_persistence():
    e=build_episodes([trade(1,12000)],now=13000)[0];t=e["cutoff_ts"]
    assert label_episode(e,PriceSeries([(t+300,.2),(t+3600,.3),(t+4500,.28)]),t+5000)["label"]==1
    assert label_episode(e,[(t+300,.3),(t+3600,.3),(t+4500,.3)],t+5000)["label"]==0
    assert label_episode(e,[(t+300,.2),(t+3600,.3),(t+4500,.19)],t+5000)["label"]==0


def test_live_incomplete_minute_not_scored():
    assert not build_episodes([trade(1,12000)],now=12001)


def test_temporal_label_windows_do_not_overlap_splits():
    rows=[dict(episode_id=str(i),cutoff_ts=i*3600) for i in range(100)]
    a,b,c=temporal_split(rows)
    assert max(r["cutoff_ts"] for r in a)+4800<min(r["cutoff_ts"] for r in b)
    assert max(r["cutoff_ts"] for r in b)+4800<min(r["cutoff_ts"] for r in c)


def test_store_upsert_and_mirror_idempotent():
    s=Store(":memory:");r=duckdb.connect();now=time.time()
    row=dict(worker_id="test",details={"status":"okay"},updated_at=now)
    s.put("activity_heartbeat",[row]);s.put("activity_heartbeat",[row]);s.mirror(r);s.mirror(r)
    assert r.execute("SELECT count(*) FROM activity_heartbeat").fetchone()[0]==1


def test_discovery_preserves_candidate_result():
    remote=duckdb.connect()
    remote.execute("CREATE TABLE v_market_latest(venue VARCHAR,market_id VARCHAR,event_id VARCHAR,event_title VARCHAR,title VARCHAR,condition_id VARCHAR,clob_token_ids VARCHAR,close_time TIMESTAMPTZ,first_seen_at TIMESTAMPTZ)")
    remote.execute("INSERT INTO v_market_latest VALUES ('polymarket','1','e','Jensen return','Will Jensen return?','c','[\"yes\",\"no\"]',NULL,current_timestamp)")
    remote.execute("CREATE MACRO nodes_asof(a,b) AS TABLE SELECT 'mkt:polymarket:1' node_id,'market' node_type")
    s=Store(":memory:");assert discover(remote,s)==1
    assert s.rows("SELECT market_id FROM activity_markets")[0]["market_id"]=="1"


def test_failed_page_preserves_resume_cursor(monkeypatch):
    from activity import venues
    s=Store(":memory:");m=dict(venue="polymarket",market_id="m",condition_id="c")
    calls=[]
    def page(http,market,cursor,historical):
        calls.append(cursor)
        if cursor is None:return [trade(1,12000)],"next",dict(rows=1,invalid=0,payload={})
        raise RuntimeError("network")
    monkeypatch.setattr(venues,"trade_page",page)
    backfill_market(s,None,m,max_pages=2)
    assert s.rows("SELECT cursor,state FROM activity_coverage")[0]==dict(cursor="next",state="error")
    backfill_market(s,None,m,max_pages=1)
    assert calls==[None,"next","next"]


def test_stream_requires_snapshot_and_invalidates_after_gap():
    class Archive:
        def write(self,x):pass
    stream=BookStream([dict(assets_json='["yes"]',market_id="m")],Archive())
    delta=dict(event_type="price_change",price_changes=[dict(asset_id="yes",side="BUY",price=".2",size="10")])
    stream.handle(delta);assert not stream.books
    stream.handle(dict(event_type="book",asset_id="yes",bids=[dict(price=".1",size="10")],asks=[dict(price=".2",size="10")]))
    assert stream.snapshots()
    stream.invalidate("gap");assert not stream.snapshots()


def test_real_training_path_on_test_fixture_and_no_automatic_insider_labels():
    s=Store(":memory:")
    rows=[]
    for i in range(400):
        f={k:0.0 for k in FEATURES};f.update(log_notional=i%10,relative_notional=1+i%20,probability=.2,warmup=1)
        rows.append(dict(episode_id=str(i),cutoff_ts=100000+i*3600,features=f,label=i%2,
                 label_details="{}",family_id="e"+str(i%8),n_fills=1,feature_version=FEATURE_VERSION,updated_at=time.time()))
    s.put("activity_episodes",rows)
    result=train(s)
    assert result["status"]=="trained" and result["book_training_rows"]==0
    assert "book_available" not in result["feature_names"]
    assert "not insider labels" in result["label_source"]
    assert score(s)["scored"]==400
    assert score(s)["scored"]==0


def test_activity_api_auth_reviews_and_empty_state():
    con=duckdb.connect();con.execute(SCHEMA)
    def db():yield con.cursor()
    def key(x_api_key:str=Header(default="")):
        if x_api_key!="test":raise HTTPException(401)
    app=FastAPI(dependencies=[Depends(key)]);install(app,db);client=TestClient(app)
    assert client.get("/activity/status").status_code==401
    headers={"X-API-Key":"test"}
    assert client.get("/activity/status",headers=headers).json()["initialized"]
    con.execute("INSERT INTO activity_episodes (episode_id) VALUES ('e')")
    r=client.post("/activity/episodes/e/reviews",headers=headers,json={"label":"external_finding"})
    assert r.status_code==422
    r=client.post("/activity/episodes/e/reviews",headers=headers,json={"label":"inconclusive","note":"missing book"})
    assert r.status_code==200
    assert con.execute("SELECT label FROM activity_reviews").fetchone()[0]=="inconclusive"
