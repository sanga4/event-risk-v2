/* Existing page supplies api(), esc(), and API-key storage. No third-party chart dependency. */
const Activity = (() => {
  const el = id => document.getElementById(id);
  let ticket = 0, opened = false, selected = null, timer = null;
  const money = v => Number(v || 0).toLocaleString(undefined, {style:"currency",currency:"USD",maximumFractionDigits:0});
  const date = v => v ? new Date(v * 1000).toLocaleString() : "—";
  // Keep the source's fractional seconds; Date.toLocaleString would discard them.
  const exactTime = v => v ? v.replace("T"," ").replace(/Z$/, " UTC") : "Unavailable";
  const venueName = v => v === "polymarket" ? "Polymarket" : "Kalshi";
  const contractButton = r => `<button data-ac-contract="${esc(r.market_id)}" data-ac-contract-venue="${esc(r.venue)}">View on ${venueName(r.venue)} ↗</button>`;
  const num = v => v == null ? "—" : Number(v).toLocaleString();
  const pct = v => v == null ? "—" : (v * 100).toFixed(1) + "%";
  const score = v => v == null ? "unscored" : Number(v).toFixed(1);
  const td = v => `<td>${esc(v == null ? "—" : String(v))}</td>`;
  function shell() {
    el("activity").innerHTML = `<div id="ac-main"><header><h2>Unusual activity</h2><p>Trading episodes, historical evidence and model results</p><button id="ac-refresh">Refresh</button></header>
      <p id="ac-status" role="status">Loading activity data…</p><div id="ac-counts" class="rs-tiles"></div>
      <div class="ac-controls"><input id="ac-search" placeholder="Search markets, e.g. Jensen" aria-label="Search activity markets"><select id="ac-venue" aria-label="Venue"><option value="all">Both venues</option><option>polymarket</option><option>kalshi</option></select>
      <select id="ac-sort" aria-label="Order"><option value="anomaly">Most unusual</option><option value="recent">Most recent</option></select>
      <label>Min percentile <input id="ac-min" type="number" value="0" min="0" max="100" style="width:65px"></label><label>Min executed $ <input id="ac-notional" type="number" value="1000" min="0" style="width:90px"></label></div>
      <div class="tabs" id="ac-tabs"><button data-ac-tab="episodes" aria-selected="true">Episodes</button><button data-ac-tab="models">Model results</button><button data-ac-tab="coverage">Data coverage</button><button data-ac-tab="dataset">Training data</button></div><div id="ac-content"></div>
      <p class="note">Anomaly scores are percentiles within the captured training population. Repricing forecasts are experimental, uncalibrated estimates. Review labels are recorded separately. Historical depth and public-news coverage are shown when available.</p></div>
      <aside id="ac-detail"><p class="note">Select an episode to inspect its evidence.</p></aside>`;
    el("ac-refresh").onclick = refresh;
    for (const id of ["ac-search","ac-venue","ac-sort","ac-min","ac-notional"]) el(id).onchange = () => loadTab("episodes");
    el("ac-tabs").onclick = e => { const b=e.target.closest("[data-ac-tab]"); if(b) loadTab(b.dataset.acTab); };
    el("ac-content").onclick = e => {
      const b=e.target.closest("[data-ac-contract]");
      if(b){openContract(b);return;}
      const r=e.target.closest("[data-ac-episode]");if(r) detail(r.dataset.acEpisode);
    };
  }
  async function openContract(button) {
    const w=window.open("about:blank","_blank");if(w)w.opener=null;
    button.disabled=true;
    try {
      const d=await api(`/activity/contracts/${encodeURIComponent(button.dataset.acContractVenue)}/${encodeURIComponent(button.dataset.acContract)}`);
      if(w)w.location.replace(d.url);else el("ac-status").innerHTML=`Popup blocked. <a href="${esc(d.url)}" target="_blank" rel="noopener noreferrer">View contract ↗</a>`;
    } catch(e){if(w)w.close();el("ac-status").textContent=e.message;}
    finally{button.disabled=false;}
  }
  async function refresh() {
    const t=++ticket;
    try {
      const d=await api("/activity/status"); if(t!==ticket)return;
      el("ac-status").textContent = d.initialized ? `Worker: ${d.status.replaceAll("_"," ")} · Last published ${date(d.heartbeat?.updated_at)} · News timeline: ${d.news_coverage}` : "Activity worker is initializing. Historical data will appear as collection progresses.";
      el("ac-counts").innerHTML = [["Markets",d.counts.markets],["Executions",d.counts.trades],["Episodes",d.counts.episodes],["Outcome labels",d.counts.labelled],["Recorded books",d.counts.books]].map(([k,v])=>`<div><span>${esc(k)}</span><b>${num(v||0)}</b></div>`).join("");
      await loadTab(document.querySelector("#ac-tabs [aria-selected=true]")?.dataset.acTab || "episodes");
    } catch(e) {el("ac-status").textContent=e.message;}
  }
  async function loadTab(tab) {
    const t=++ticket;
    for(const b of el("ac-tabs").querySelectorAll("button"))b.setAttribute("aria-selected",String(b.dataset.acTab===tab));
    el("ac-content").innerHTML='<p class="note">Loading…</p>';
    try {
      if(tab==="episodes") {
        const d=await api("/activity/episodes",{q:el("ac-search").value,venue:el("ac-venue").value,sort:el("ac-sort").value,minimum:el("ac-min").value,min_notional:el("ac-notional").value,limit:100});if(t!==ticket)return;
        el("ac-content").innerHTML = d.items.length ? `<table class="rs-table"><thead><tr><th>Market / episode</th><th>Trade / outcome</th><th>Executed</th><th>Anomaly percentile</th><th>Price</th><th>Evidence</th><th>First execution (UTC)</th></tr></thead><tbody>${d.items.map(r=>`<tr tabindex="0" data-ac-episode="${esc(r.episode_id)}"><td><b>${esc(r.title)}</b><div class="meta">${esc(r.venue)} · ${r.n_fills} fills</div></td>${td(r.trade_description)}${td(money(r.notional))}${td(score(r.anomaly))}${td(pct(r.price))}${td(r.quality.book_available?"Trades + book":"Trades only")}${td(exactTime(r.execution_at))}</tr>`).join("")}</tbody></table>` : '<p class="note">No matching episodes yet. Inspect Data coverage for collection progress or broaden the filters.</p>';
      } else if(tab==="models") {
        const d=await api("/activity/models");if(t!==ticket)return;
        el("ac-content").innerHTML=d.items.length?d.items.map(r=>{const m=r.metrics;return `<article class="ac-card"><h3>${esc(r.model_type)}</h3><p>Model ${esc(r.model_id)} · ${esc(r.status)} · trained ${date(r.updated_at)}</p><dl><dt>Training episodes</dt><dd>${num(m.training_rows)}</dd><dt>Event families</dt><dd>${num(m.family_count)}</dd><dt>Historical book examples in training</dt><dd>${num(m.book_training_rows)}</dd><dt>Forecast status</dt><dd>${esc(m.supervised_status)}</dd><dt>Forecast training / positive episodes</dt><dd>${num(m.supervised_training_rows)} / ${num(m.supervised_training_positives)}</dd><dt>Forecast validation gate</dt><dd>${esc(m.forecast_gate||"insufficient training labels")} · shadow only</dd><dt>Outcome target</dt><dd>${esc(m.label_definition)}</dd></dl><p class="note">${esc(m.label_source)}. ${esc((m.limitations||[]).join(". "))}</p><h4>Untouched chronological test</h4><pre>${esc(JSON.stringify(m.test||{status:"insufficient labelled test data"},null,2))}</pre><h4>Unseen event-family test</h4><pre>${esc(JSON.stringify(m.unseen_family_test||{status:"not available"},null,2))}</pre><details><summary>Feature list and dataset fingerprint</summary><p>${esc(m.feature_names.join(", "))}</p><code>${esc(r.dataset_hash)}</code></details></article>`;}).join(""):'<p class="note">Training waits for enough independent historical episodes and time coverage. No synthetic training rows are inserted.</p>';
      } else if(tab==="coverage") {
        const d=await api("/activity/coverage",{q:el("ac-search").value,limit:200});if(t!==ticket)return;
        el("ac-content").innerHTML=`<p class="note">Complete means the endpoint pagination was exhausted for that partition, not that all historical order books exist. Missing and capped imports remain explicit.</p><table class="rs-table"><tr><th>Market</th><th>Source</th><th>State</th><th>Rows observed</th><th>Earliest execution (UTC)</th><th>Issue</th></tr>${d.items.map(r=>`<tr><td>${esc(r.title)}<div>${contractButton(r)}</div></td>${td(`${r.venue} / ${r.mode||"queued"}`)}${td(r.state||"queued")}${td(num(r.rows_seen))}${td(exactTime(r.first_execution_at))}${td(r.error)}</tr>`).join("")}</table><h3>Raw and historical archives</h3>${d.archives.length?`<table class="rs-table"><tr><th>Source</th><th>State</th><th>Bytes</th><th>Recorded</th></tr>${d.archives.map(r=>`<tr>${td(r.source)}${td(r.state)}${td(num(r.size_bytes))}${td(date(r.updated_at))}</tr>`).join("")}</table>`:'<p class="note">Archive manifests will appear after capture or import.</p>'}`;
      } else {
        const d=await api("/activity/dataset",{limit:1000});if(t!==ticket)return;
        el("ac-content").innerHTML=`<p>${esc(d.target||"")}. Showing ${d.items.length} rows.</p><button id="ac-export">Download these training rows</button><table class="rs-table"><tr><th>Market</th><th>Trade / outcome</th><th>First execution (UTC)</th><th>Scoring cutoff (UTC)</th><th>Label</th><th>Reason</th><th>Feature version</th></tr>${d.items.slice(0,100).map(r=>`<tr data-ac-episode="${esc(r.episode_id)}"><td>${esc(r.venue+":"+r.market_id)}<div>${contractButton(r)}</div></td>${td(r.trade_description)}${td(exactTime(r.execution_at))}${td(exactTime(r.feature_cutoff_at))}${td(r.label==null?"unlabelled":r.label)}${td(r.label_details.reason)}${td(r.feature_version)}</tr>`).join("")}</table>`;
        el("ac-export").onclick=()=>{const a=document.createElement("a");a.href=URL.createObjectURL(new Blob([d.items.map(x=>JSON.stringify(x)).join("\n")],{type:"application/x-ndjson"}));a.download="activity-training.jsonl";a.click();setTimeout(()=>URL.revokeObjectURL(a.href),1000);};
      }
    } catch(e){if(t===ticket)el("ac-content").textContent=e.message;}
  }
  function chart(trades,cutoff) {
    if(trades.length<2)return '<p class="note">Insufficient executions for a price chart.</p>';
    const start=trades[0].ts,end=trades[trades.length-1].ts,lo=Math.min(...trades.map(x=>x.price)),hi=Math.max(...trades.map(x=>x.price));
    const x=t=>10+(t-start)/Math.max(1,end-start)*360,y=p=>95-(p-lo)/Math.max(.01,hi-lo)*80;
    return `<svg viewBox="0 0 380 115" role="img" aria-label="Observed execution prices around the episode"><polyline points="${trades.map(t=>`${x(t.ts)},${y(t.price)}`).join(" ")}" fill="none" stroke="var(--question)" stroke-width="2"/><line x1="${x(cutoff)}" x2="${x(cutoff)}" y1="5" y2="100" stroke="var(--issuer)" stroke-dasharray="4"/><text x="10" y="112" fill="var(--muted)" font-size="10">${esc(pct(lo))}–${esc(pct(hi))} · dashed line: feature cutoff · executions, not quotes</text></svg>`;
  }
  async function detail(id) {
    selected=id;el("ac-detail").textContent="Loading evidence…";
    try {
      const d=await api(`/activity/episodes/${encodeURIComponent(id)}`);if(selected!==id)return;
      const e=d.episode,s=d.scores[0],f=e.features;
      el("ac-detail").innerHTML=`<div class="kind">${esc(e.venue)} · ${esc(e.market_id)}</div><h2>${esc(e.title)}</h2>
       <p><strong>${esc(e.trade_description)}</strong> · ${esc(e.exposure)} exposure</p><p>${money(e.notional)} across ${e.n_fills} fills · ${esc(e.outcome)} price ${pct(e.price)}</p>
       <dl><dt>First execution (UTC)</dt><dd>${esc(exactTime(e.first_execution_at))}</dd><dt>Last retained execution (UTC)</dt><dd>${esc(exactTime(e.last_execution_at))}</dd><dt>Scoring cutoff (UTC)</dt><dd>${esc(exactTime(e.feature_cutoff_at))}</dd></dl>
       <p>${e.contract_url?`<a id="ac-venue-link" href="${esc(e.contract_url)}" target="_blank" rel="noopener noreferrer">View on ${venueName(e.venue)} ↗</a>`:'Venue link temporarily unavailable'} · <button id="ac-explore">Explore in app</button></p>
       ${e.venue==="kalshi"?'<p class="note">Kalshi executions are expressed on the YES book. SELL YES corresponds to NO exposure.</p>':""}
       <h3>Episode executions</h3><p class="note">Exact venue execution timestamps in UTC, at the precision supplied by the source. ${d.execution_count===e.n_fills?`${num(d.execution_count)} fills.`:`${num(d.execution_count)} of ${num(e.n_fills)} episode fills remain in the active data; older fills may be archived.`}${d.executions_truncated?` Showing the first ${num(d.executions.length)} retained fills.`:""}</p>
       ${d.executions.length?`<div style="overflow-x:auto" tabindex="0" role="region" aria-label="Episode execution details"><table class="rs-table" id="ac-executions" style="white-space:nowrap"><thead><tr><th>Executed at (UTC)</th><th>Trade / outcome</th><th>Exposure</th><th>Quantity</th><th>Price</th><th>Executed $</th></tr></thead><tbody>${d.executions.map(t=>`<tr>${td(exactTime(t.execution_at))}${td(t.trade_description)}${td(t.exposure)}${td(num(t.size))}${td(pct(t.price))}${td(Number(t.notional).toLocaleString(undefined,{style:"currency",currency:"USD",minimumFractionDigits:2,maximumFractionDigits:2}))}</tr>`).join("")}</tbody></table></div>`:'<p class="note">Individual fills are no longer in the active data. The stored first execution time is shown above.</p>'}
       <h3>Market execution context</h3>${chart(d.trades,e.cutoff_ts)}
       <h3>Observed characteristics</h3>${(s?.reasons||["Waiting for a trained model"]).map(r=>`<p>${esc(r)}</p>`).join("")}
       <dl><dt>Anomaly percentile</dt><dd>${score(s?.anomaly)}</dd><dt>Repricing score</dt><dd>${s?.repricing_score==null?"Not available":pct(s.repricing_score)+" · experimental, uncalibrated"}</dd><dt>Wallet evidence</dt><dd>${esc(e.quality.wallet_scope)}</dd><dt>Book evidence</dt><dd>${e.quality.book_available?"Observed preceding book":"Unavailable"}</dd><dt>News context</dt><dd>${esc(e.quality.news_context)}</dd><dt>Observed outcome label</dt><dd>${e.label==null?esc(e.label_details.reason):e.label+" · "+esc(e.label_details.target)}</dd></dl>
       <p class="note">Forecast evidence: ${esc(s?.forecast_status||"waiting for model")}. Review-ranking score: ${s?.review_score==null?"waiting for sufficient review labels":pct(s.review_score)+" · experimental"}.</p>
       <details><summary>Features available at cutoff</summary><pre>${esc(JSON.stringify(f,null,2))}</pre></details><details><summary>Wallet address</summary><p class="ac-break">${esc(e.wallet||"Not exposed by venue")}</p></details>
       <h3>Label this episode</h3><form id="ac-review"><select name="label" aria-label="Review label"><option value="worth_reviewing">Worth investigating</option><option value="public_information">Explained by public information</option><option value="inconclusive">Inconclusive</option><option value="external_finding">Documented external finding</option></select><textarea name="note" maxlength="4000" rows="3" placeholder="Evidence and reasoning" aria-label="Review note"></textarea><input name="evidence_url" type="url" placeholder="Source URL (required for external finding)" aria-label="Evidence URL"><button>Save review label</button><p id="ac-review-status" role="status"></p></form>
       <h3>Recorded reviews (${d.reviews.length})</h3>${d.reviews.map(r=>`<div class="ac-card"><b>${esc(r.label)}</b><p>${esc(r.note)}</p><span class="meta">${date(r.updated_at)}</span></div>`).join("")}`;
      el("ac-explore").onclick=()=>{document.querySelector('nav button[data-view="explore"]').click();select(d.market_node);};
      el("ac-review").onsubmit=async ev=>{ev.preventDefault();const body=Object.fromEntries(new FormData(ev.target));const p=el("ac-review-status");try{const key=localStorage.getItem("apiKey");const r=await fetch(`/activity/episodes/${encodeURIComponent(id)}/reviews`,{method:"POST",headers:{"Content-Type":"application/json",...(key?{"X-API-Key":key}:{})},body:JSON.stringify(body)});if(!r.ok)throw Error((await r.text()).slice(0,250));await detail(id);}catch(err){p.textContent=err.message;}};
    } catch(e){el("ac-detail").textContent=e.message;}
  }
  return {open(){if(!opened){shell();opened=true;}refresh();if(!timer)timer=setInterval(()=>{if(document.body.classList.contains("activity"))refresh();},60000);}};
})();
