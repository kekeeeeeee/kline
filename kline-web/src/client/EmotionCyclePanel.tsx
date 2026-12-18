import type { OverviewExtras, ScoreView } from './overviewModel';
import { classNames, fmtPct, fmtPrice } from './format';
import { Icon } from './ui';

function ScoreCard({ title, data, tone, hint }: { title: string; data: ScoreView; tone: 'up' | 'down'; hint: string }) {
  return (
    <article className={`cycle-score-card cycle-score-${tone}`}>
      <div className="cycle-score-head">
        <div><span className="eyebrow">{tone === 'up' ? 'PROFIT EFFECT' : 'LOSS EFFECT'}</span><h3>{title}</h3></div>
        <div className="cycle-score-number">{data.score === null ? '—' : Math.round(data.score)}<small>/100</small></div>
      </div>
      <p className="muted small">{hint}</p>
      <div className="cycle-score-items">
        {data.items.length === 0 ? <span className="muted small">无可用分项</span> : data.items.map((item) => (
          <div className="cycle-score-row" key={item.label}>
            <span>{item.label}</span><div className="cycle-score-track"><i style={{ width: `${item.pct === null ? 0 : Math.max(0, Math.min(100, item.pct))}%` }} /></div><strong>{item.value}</strong>
          </div>
        ))}
      </div>
    </article>
  );
}

/** 对照原版情绪周期、龙头、题材与规则式仓位纪律，不把启发式评分包装成预测。 */
export function EmotionCyclePanel({ extras }: { extras: OverviewExtras }) {
  const { analytics, leader, themes } = extras;
  const hasCycle = Boolean(analytics && (analytics.cycle.stages.length || analytics.cycle.current || analytics.cycle.summary || analytics.cycle.temperature !== null));
  const hasLeaderOrThemes = Boolean(leader || themes.length);
  if (!hasCycle && !hasLeaderOrThemes && !analytics?.position.action) return null;
  const temperature = analytics?.cycle.temperature ?? null;
  return (
    <section className="emotion-panel" aria-labelledby="emotion-title">
      <div className="section-heading">
        <div>
          <div className="eyebrow">SENTIMENT CYCLE · 原版规则迁移</div>
          <h2 id="emotion-title">情绪周期与龙头</h2>
        </div>
        <span className="section-note">规则化指标，不是收益预测</span>
      </div>
      {analytics ? (
        <>
          <div className="cycle-layout">
            <article className="card cycle-card">
              <div className="card-head">
                <div><h3 className="card-title">周期阶段</h3><span className="muted small">{analytics.cycle.current ? `当前：${analytics.cycle.current}` : '当前阶段未计算'}</span></div>
                <div className="cycle-temperature">{temperature === null ? '—' : Math.round(temperature)}<small>{temperature === null ? '' : ' / 100 度'}</small></div>
              </div>
              <div className="cycle-stage-row" aria-label="情绪周期阶段">
                {analytics.cycle.stages.length === 0 ? <span className="muted small">阶段列表不可用</span> : analytics.cycle.stages.map((stage, index) => (
                  <span key={`${stage}-${index}`} className={classNames('cycle-stage', stage === analytics.cycle.current && 'active')}>{stage}</span>
                ))}
              </div>
              {temperature !== null ? <div className="cycle-temp-track" aria-hidden="true"><i style={{ width: `${Math.max(0, Math.min(100, temperature))}%` }} /></div> : null}
              <div className="cycle-summary">{analytics.cycle.summary || '来源未提供文字解读；可用指标与阶段标签仍按原规则计算。'}</div>
              <details className="cycle-rules">
                <summary>这是怎样算出来的？</summary>
                <p>基于涨停/炸板/跌停池与指数涨幅，由后端确定的阈值模型给出温度、阶段、赚钱/亏钱效应等分项。数据源缺失时不为空值补零；结果不是统计预测，也不是针对个人的投资建议。模型不对历史结果作保证。</p>
              </details>
            </article>
            <article className="card cycle-position-card">
              <div className="eyebrow">RISK DISCIPLINE · 非个性化</div>
              <div className="cycle-position-main"><strong>{analytics.position.pct === null ? '—' : `${analytics.position.pct}%`}</strong><span>{analytics.position.action || '仓位纪律未计算'}</span></div>
              <p className="muted small">保留旧版的风险纪律展示；它不使用你的资产、持仓或风险承受能力，不应当作实际交易指令。</p>
              <div className="cycle-position-grid">
                {analytics.position.sub.map((item) => <div key={item.label}><span>{item.label}</span><strong>{item.val}</strong></div>)}
              </div>
              {analytics.attack.verdict ? <div className="cycle-attack"><span>赚钱效应对比</span><strong>{analytics.attack.verdict} · {analytics.attack.tag || '—'}</strong><small>差值 {analytics.attack.diff === null ? '—' : `${analytics.attack.diff > 0 ? '+' : ''}${analytics.attack.diff}`}</small></div> : null}
            </article>
          </div>
          <div className="cycle-score-grid">
            <ScoreCard title="赚钱效应" data={analytics.profit} tone="up" hint="原版阈值分数；读取涨停/连板/最高板/封板率等当前盘面特征。" />
            <ScoreCard title="亏钱效应" data={analytics.loss} tone="down" hint="原版阈值分数；读取跌停/炸板/指数回撤等当前盘面特征。" />
          </div>
        </>
      ) : null}
      {hasLeaderOrThemes ? (
        <div className="cycle-bottom-grid">
          <article className="card cycle-leader-card">
            <div className="card-head"><h3 className="card-title">当前龙头样本</h3><span className="card-note">按涨停池连板与封板/成交额排序</span></div>
            {leader ? (
              <>
                <div className="cycle-leader-name"><span className={classNames('tone-' + leader.tone)}>{leader.name}</span><code>{leader.code}</code>{leader.boards !== null ? <span className="pill pill-warn">{leader.boards} 板</span> : null}</div>
                <div className="cycle-leader-metrics">
                  <span><small>所属行业</small><strong>{leader.industry}</strong></span>
                  <span><small>涨跌幅</small><strong className={leader.tone === 'up' ? 'tone-up' : leader.tone === 'down' ? 'tone-down' : ''}>{fmtPct(leader.pct)}</strong></span>
                  <span><small>换手率</small><strong>{fmtPct(leader.turnover, 2, false)}</strong></span>
                  <span><small>成交额(亿)</small><strong>{leader.amountYi === null ? '—' : fmtPrice(leader.amountYi)}</strong></span>
                  <span><small>封板资金(亿)</small><strong>{leader.sealYi === null ? '—' : fmtPrice(leader.sealYi)}</strong></span>
                </div>
                <div className="row-actions">
                  <a className="row-link" href={`#/chart?code=${encodeURIComponent(leader.code)}&name=${encodeURIComponent(leader.name)}`}><Icon name="chart" size={14} />打开该标的 K 线<Icon name="chevronRight" size={13} /></a>
                  <a className="row-link" href={`#/reports?code=${encodeURIComponent(leader.code)}&name=${encodeURIComponent(leader.name)}`}><Icon name="sparkles" size={14} />带入 AI 深度分析<Icon name="chevronRight" size={13} /></a>
                </div>
              </>
            ) : <p className="muted small">当前未取得可判定的龙头样本；不以名称猜测。</p>}
          </article>
          <article className="card cycle-theme-card">
            <div className="card-head"><h3 className="card-title">涨停题材分布</h3><span className="card-note">以来源“所属行业”字段聚合，不等同交易所行业分类</span></div>
            {themes.length === 0 ? <p className="muted small">没有可用的题材聚合。</p> : (
              <div className="cycle-theme-list">
                {themes.map((theme) => <div className="cycle-theme" key={theme.name}><div><strong>{theme.name}</strong><span className="pill pill-neutral">{theme.count} 家</span></div><p>{theme.samples.length ? theme.samples.join('、') : '来源未给出样本名称'}</p></div>)}
              </div>
            )}
          </article>
        </div>
      ) : null}
    </section>
  );
}
