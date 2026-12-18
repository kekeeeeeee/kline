// 本地测试用 OpenAI-compatible 桩；仅监听回环地址，不访问任何外部模型。
import http from 'node:http';
let calls = 0;
let delay = Number(process.env.STUB_DELAY_MS || 1600);
const server = http.createServer((req, res) => {
  const json = (status, value) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(value)); };
  if (req.method === 'GET' && req.url === '/__calls') return json(200, { calls, delay });
  if (req.method === 'POST' && req.url === '/__config') { let s=''; req.on('data',(c)=>{s+=c}).on('end',()=>{ try{const v=JSON.parse(s);if(typeof v.delay==='number')delay=v.delay;json(200,{ok:true,delay})}catch{json(400,{error:'bad'})} }); return; }
  if (req.method !== 'POST' || req.url !== '/v1/chat/completions') return json(404, { error: 'not found' });
  if (req.headers.authorization !== 'Bearer local-stub-only') return json(401, { error: 'bad test token' });
  let body = ''; req.on('data', (c) => { body += c; if (body.length > 2_000_000) req.destroy(); });
  req.on('end', () => {
    try { const j = JSON.parse(body); if (j.stream !== false) return json(400,{error:'non-streaming only'}); const prompt = j.messages?.map((m) => m.content).join('\n') || ''; const stage = /阶段：([^\n]+)/.exec(prompt)?.[1] || '分析'; calls += 1;
      setTimeout(() => {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ id: `stub-${calls}`, object: 'chat.completion', model: j.model, choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: `## ${stage}\n\n这是本机桩模型的流程测试文本，不是真实金融研究。\n\n- 已收到有限事实快照；缺失维度不推断。\n- 仅供学习研究，不构成投资建议。` } }] }));
      }, delay);
    } catch { json(400, { error: 'bad json' }); }
  });
});
server.listen(8999, '127.0.0.1', () => console.log('stub model listening on 127.0.0.1:8999'));
