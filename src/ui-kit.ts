/** Общие цвета, типографика, поля, кнопки и индикаторы локальных экранов. */
export const baseStyles: string = `
    :root{font:15px/1.5 -apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;color:#172e29;background:#f4f6f3;--accent:#176647;--line:#dce4dd;--muted:#586a63}
    *{box-sizing:border-box;min-width:0}
    body,h1,h2,h3,p,figure,pre{margin:0}
    body{overflow-wrap:anywhere}
    h1,h2,h3{letter-spacing:-.025em;line-height:1.25}
    h1,h3{font-size:1.12rem}
    h2{font-size:1.36rem}
    a{color:var(--accent);text-underline-offset:3px}
    header{background:#133d34;color:white}
    header>div,main{max-width:1360px;margin:auto;padding:0 32px}
    header>div,.bar,.actions,.row{display:flex;align-items:center;gap:12px;flex-wrap:wrap}
    header>div{min-height:68px;padding-block:12px}
    header a{margin-left:auto;color:white;font-size:.92rem;text-decoration:none}
    header a:hover{text-decoration:underline}
    header svg{width:32px}
    header span{color:#c3d9cf;border-left:1px solid #477065;padding-left:14px}
    main{display:grid;grid-template-columns:296px minmax(0,1fr);gap:24px;padding-block:28px 80px;align-items:start}
    nav,.stack,#editor{display:grid;gap:16px}
    section,.card{border:1px solid var(--line);border-radius:16px;background:white;padding:22px;box-shadow:0 2px 3px #18382904}
    nav section,nav .card{padding:18px}
    section>*+*,.card>*+*,.fields>*+*{margin-top:14px}
    .bar{justify-content:space-between}
    .row{align-items:flex-start}
    .row>*{flex:1 1 152px}
    .actions{gap:8px}
    .actions label{flex:1 1 235px}
    label,button{font-weight:550;font-size:.91rem}
    label{display:block}
    input,select,textarea,button{font:inherit;color:inherit;background:white;border-radius:8px;border:1px solid #bfcfc5;max-width:100%}
    input,select,textarea{width:100%;margin-top:5px;font-weight:400;padding:9px 10px;display:block}
    textarea{min-height:72px;resize:vertical;line-height:1.45}
    input[type=checkbox],input[type=radio]{display:inline-block;width:16px;height:16px;accent-color:var(--accent);margin:0 7px 0 0;vertical-align:-3px}
    input[type=file]{font-size:.84rem;padding:6px}
    input[readonly]{background:#edf1ee;color:var(--muted)}
    button,input::file-selector-button{cursor:pointer;font-size:.9rem;font-weight:600;line-height:1.35;padding:9px 13px}
    input::file-selector-button{border:0;background:#e6f0e9;border-radius:5px;color:#23483f;font-size:inherit;padding:5px 8px}
    button:hover:enabled,.item[aria-current]{background:#e8f4ec;border-color:#94baa3}
    button.primary{background:var(--accent);border-color:var(--accent);color:white}
    button.primary:hover:enabled{background:#104c36}
    button:disabled{opacity:.5;cursor:default}
    button.link{border:0;padding:5px 2px;background:none;color:var(--accent)}
    button.remove{color:#9e3f31;font-weight:500;font-size:.86rem}
    :focus-visible{outline:3px solid #539bde;outline-offset:3px}
    summary{cursor:pointer;font-weight:600}
    summary::marker{color:var(--accent)}

    [hidden],.hide{display:none!important}
    header a{display:inline-flex;align-items:center;gap:8px}
    header a:focus-visible{outline-color:#fff}
    :root{--surface:#e9f4ec;--forest:#133d34;--paper:#f7faf6}
    .eyebrow{font-size:.77rem;letter-spacing:.13em;text-transform:uppercase;font-weight:650;color:#386b57}
    .muted,figcaption{color:var(--muted);font-size:.9rem;font-weight:400}
    .badge{display:inline-block;color:#18563a;background:#e6f3e7;font-size:.82rem;font-weight:600;border-radius:20px;padding:4px 10px}
    .error{color:#a42626;white-space:pre-wrap}
    button{min-height:40px}
    button.primary{padding:11px 18px}
    .hero{background:linear-gradient(112deg,#eef5ea,#d8eadc);padding:26px 28px;border-radius:16px;border:1px solid var(--line)}
    .hero h2{font-size:clamp(1.48rem,2.1vw,2rem);margin-block:5px}
    .hint{border-radius:11px;padding:14px 16px;background:#eff6ef;color:#335a49}
    .flow{display:flex;gap:9px;align-items:center;flex-wrap:wrap}
    .flow b,.step-no{display:inline-grid;place-items:center;min-width:28px;height:28px;background:#dcece0;border-radius:50%;font-weight:600;color:#236047}
    .flow span{font-size:.9rem;font-weight:550;color:#445b51}
    .flow span+span:before{content:"→";padding-right:10px;color:#71927f}
    .flow b{margin-right:6px}
    .flow [aria-current] b{background:#176647;color:white}
    input:focus,textarea:focus,select:focus{border-color:var(--accent)}
    button:enabled:active{transform:translateY(1px)}
    @media(max-width:850px){
      header>div{padding-inline:16px;gap:8px;min-height:60px}
      header span{display:none}
      header a{font-size:.84rem}
      .hero{padding:18px}
      .flow{gap:7px}.flow span+span:before{display:none}
      .flow b{min-width:22px;height:22px}
    }
`;

/** Знак со слоями паспорта в шапке каждого экрана. */
export const brandMark: string = `<svg aria-hidden="true" viewBox="0 0 32 32" fill="none" stroke="#bce3c6" stroke-width="2.4" stroke-linejoin="round" stroke-linecap="round"><path d="M2 10 16 3 30 10 16 17Z" fill="#bce3c6"/><path d="m2 16 14 7 14-7M2 22l14 7 14-7"/></svg>`;

/** Миниатюра с палитрой и листами бумаги рядом с названием текущего паспорта. */
export const paperArt: string = `<svg aria-hidden="true" viewBox="0 0 154 94" width="136" fill="none">
  <g transform="rotate(10 86 48)">
    <rect x="57" y="6" width="88" height="74" rx="9" fill="#87b69a"/>
    <rect x="51" y="10" width="86" height="74" rx="9" fill="#fff9ee"/>
    <rect x="59" y="18" width="70" height="56" rx="6" fill="#f3b473"/>
    <circle cx="106" cy="36" r="13" fill="#fff3c8"/>
    <path d="M59 57 78 35 108 62 129 43V74H59Z" fill="#568673"/>
    <path d="m59 65 29-11 20 9 21-7v18H59Z" fill="#184e40"/>
  </g>
  <g transform="rotate(-13 55 65)">
    <rect x="6" y="40" width="97" height="40" rx="8" fill="#fff"/>
    <path stroke-width="18" stroke-linecap="round" d="M23 56v8" stroke="#17493d"/>
    <path stroke-width="18" stroke-linecap="round" d="M44 56v8" stroke="#64a085"/>
    <path stroke-width="18" stroke-linecap="round" d="M65 56v8" stroke="#f6ce8c"/>
    <path stroke-width="18" stroke-linecap="round" d="M86 56v8" stroke="#df8259"/>
  </g>
</svg>`;
