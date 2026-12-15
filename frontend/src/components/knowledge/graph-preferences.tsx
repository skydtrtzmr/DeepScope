import { createContext, useContext, useState } from 'react';

type Preferences = {
  depth: number; neighbors: number; layers: number; breadth: number; batch: number; tracking: boolean;
  orders?: Record<string, string[]>; showFiles?: boolean; threshold?: number;
};
const defaults: Preferences = { depth: 2, neighbors: 99, layers: 3, breadth: 5, batch: 5, tracking: true };

export function useBrowserPreferences(domain: string) {
  const key = `knowledge-graph-preferences:${domain}`;
  const [data, setData] = useState<Preferences>(() => {
    try { return { ...defaults, ...JSON.parse(localStorage.getItem(key) || '{}') }; }
    catch { return defaults; }
  });
  const [temporary, setTemporary] = useState(false);
  function update(patch: Partial<Preferences>) {
    const next = { ...data, ...patch };
    setData(next);
    try {
      localStorage.setItem(key, JSON.stringify(next));
      setTemporary(false);
    } catch { setTemporary(true); }
  }
  return { data, update, temporary };
}

export const GraphPreferences = createContext<ReturnType<typeof useBrowserPreferences> | null>(null);
export function useGraphPreferences() {
  const prefs = useContext(GraphPreferences);
  if (!prefs) throw new Error('缺少图谱偏好设置');
  return prefs;
}

export function PreferenceNumber({ label, value, min, max, change }: {
  label: string; value: number; min: number; max?: number; change: (value: number) => void;
}) {
  const [draft, setDraft] = useState<string>();
  return <label className="preference-number">{label}
    <input type="number" min={min} max={max} step={1} inputMode="numeric" value={draft ?? value}
      onChange={e => {
        const { value: text, valueAsNumber: n, validity } = e.currentTarget;
        setDraft(text);
        if (validity.valid && Number.isSafeInteger(n)) change(n);
      }}
      onBlur={() => setDraft(undefined)} />
  </label>;
}

export function GraphPreferencesPanel() {
  const { data, update } = useGraphPreferences();
  const fields = [['batch','每批加载数量',1,10],
    ['depth','高亮深度（跳）',0,3],['neighbors','每个实体的高亮邻居数',0,99]] as const;
  return <section className="knowledge-preference-section">
    <strong>图谱探索</strong>
    {fields.map(([key,label,min,max]) => <PreferenceNumber key={key} label={label} min={min} max={max}
      value={data[key]} change={value => update({ [key]: value })} />)}
    <label className="preference-check"><input type="checkbox" checked={data.tracking}
      onChange={e => update({tracking:e.target.checked})} />跟踪选中节点</label>
  </section>;
}
