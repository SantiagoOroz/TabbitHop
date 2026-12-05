(() => {
  const css = `
  #cap{pointer-events:none;position:fixed;left:50%;bottom:26px;transform:translate(-50%,16px);z-index:99998;background:rgba(11,16,40,.94);color:#FFF7EC;
    padding:14px 30px;border-radius:999px;font:700 25px 'Bricolage Grotesque Variable','Inter Variable',system-ui,sans-serif;opacity:0;
    transition:opacity .35s ease, transform .35s ease;box-shadow:0 10px 30px rgba(0,0,0,.4);white-space:nowrap;border:2px solid #FF7A2F}
  #cap.on{opacity:1;transform:translate(-50%,0)}
  #cap:before{content:'';display:inline-block;width:12px;height:12px;border-radius:50%;background:#FF7A2F;margin-right:14px;vertical-align:1px}
  #fc{position:fixed;left:0;top:0;width:34px;height:34px;z-index:99999;pointer-events:none;transition:transform .9s cubic-bezier(.45,0,.2,1);
    filter:drop-shadow(0 3px 4px rgba(0,0,0,.45))}
  #rip{position:fixed;z-index:99997;width:20px;height:20px;border-radius:50%;border:4px solid #FF7A2F;pointer-events:none;opacity:0;margin:-10px 0 0 -10px}
  .glow{outline:4px solid #FF7A2F !important;outline-offset:6px;border-radius:10px}
  `;
  function boot(){
    if (document.getElementById('demo-st')) return;
    const st=document.createElement('style'); st.id='demo-st'; st.textContent=css; document.head.append(st);
    const cap=document.createElement('div'); cap.id='cap';
    const fc=document.createElement('div'); fc.id='fc'; fc.style.transform='translate(900px,900px)';
    fc.innerHTML='<svg viewBox="0 0 24 24" width="34" height="34"><path d="M4 2l15 9-6.5 1.5L9.5 19z" fill="#fff" stroke="#1E2A4A" stroke-width="1.6" stroke-linejoin="round"/></svg>';
    const rip=document.createElement('div'); rip.id='rip';
    document.body.append(cap,fc,rip);
  }
  window.__d = {
    boot,
    caption(t){ boot(); const c=document.getElementById('cap'); if(!t){c.classList.remove('on');return} c.textContent=t; c.classList.add('on') },
    cur(x,y){ boot(); document.getElementById('fc').style.transform=`translate(${x}px,${y}px)` },
    ripple(x,y){ const r=document.getElementById('rip'); r.style.left=x+'px'; r.style.top=y+'px'; r.animate([{opacity:.9,transform:'scale(.4)'},{opacity:0,transform:'scale(3.2)'}],{duration:600,easing:'ease-out'}) },
    glow(sel,on){ document.querySelectorAll(sel).forEach(n=>n.classList.toggle('glow',on)) },
    scrollTo(y,ms){ const el=document.scrollingElement; const y0=el.scrollTop,t0=performance.now(); const f=n=>{const k=Math.min(1,(n-t0)/ms);const e=k<.5?4*k*k*k:1-Math.pow(-2*k+2,3)/2;el.scrollTop=y0+(y-y0)*e;if(k<1)requestAnimationFrame(f)};requestAnimationFrame(f) }
  };
})();
