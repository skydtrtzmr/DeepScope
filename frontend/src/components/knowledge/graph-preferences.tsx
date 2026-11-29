import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { base, read } from './util';

type Preferences = { depth: number; neighbors: number; layers: number; breadth: number; batch: number; tracking: boolean };
export function useGraphPreferences(domain: string) {
  return useQuery({ queryKey: ['graph-preferences', domain], staleTime: Infinity,
    queryFn: ({signal}) => read<Preferences>(base + '/' + encodeURIComponent(domain) + '/graph-settings', signal) });
}
export function GraphPreferencesPanel({domain}: {domain:string}) {
  const query = useGraphPreferences(domain);
  const client = useQueryClient();
  const [draft, edit] = useState<Preferences>();
  const [saving, busy] = useState(false);
  const [message, report] = useState('');
  const value = draft ?? query.data;
  if (!value) return <p>{query.error?.message ?? '正在读取图谱参数…'}</p>;
  async function save() {
    busy(true);
    try {
      const response = await fetch(base + '/' + encodeURIComponent(domain) + '/graph-settings', {
        method:'PUT', headers:{'Content-Type':'application/json'}, body:JSON.stringify(draft) });
      if (!response.ok) throw new Error('保存失败，请检查参数');
      client.setQueryData(['graph-preferences', domain], await response.json());
      edit(undefined); report('已保存到本业务域');
    } catch(e) { report((e as Error).message); } finally { busy(false); }
  }
  const fields = [['layers','探索深度（跳）',1,6],['breadth','每个实体的探索广度',1,20],['batch','每批成员或直接关联数',1,10],
    ['depth','高亮深度（跳）',0,3],['neighbors','每个实体的高亮邻居数',0,99]] as const;
  return <fieldset disabled={saving} className="graph-domain-settings"><legend>图谱探索</legend>
    {fields.map(([key,label,min,max]) => <label key={key}>{label}<input type="number" min={min} max={max} value={value[key]}
      onChange={e=>edit({...value,[key]:Math.min(max,Math.max(min,Math.floor(Number(e.target.value))))})}/></label>)}
    <label>跟踪选中节点<input type="checkbox" checked={value.tracking} onChange={e=>edit({...value,tracking:e.target.checked})}/></label>
    <button disabled={!draft} onClick={save}>保存到本业务域</button><small role="status">{message}</small>
  </fieldset>;
}
