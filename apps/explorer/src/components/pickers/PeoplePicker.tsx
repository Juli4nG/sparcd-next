import { useMemo } from 'react';
import { listKeys, only, tick } from '@/data';
import { fmtN, plural } from '@/lib/format';
import { useView } from '@/lib/useView';
import { useStore } from '@/store';
import { ListPicker, useWithout } from './shared';

/** Photos and locations per person, ignoring the People filter. */
export function usePersonCounts() {
  const { model, grouping } = useView();
  const without = useWithout('people');
  return useMemo(() => {
    const counts = model.people.map(() => ({ photos: 0, locations: new Set<string>() }));
    for (const i of without.photos) {
      const site = model.sites[model.photos.site[i]];
      const of = counts[model.photos.person[i]];
      of.photos++;
      of.locations.add(grouping.separate ? site.key : site.groupKey);
    }
    return counts;
  }, [model, without, grouping]);
}

export function PeoplePicker() {
  const { model, filters } = useView();
  const setFilters = useStore((s) => s.setFilters);
  const counts = usePersonCounts();
  const off = new Set(filters.people.hidden);
  return (
    <ListPicker
      title="People"
      noun="person"
      rows={model.people.map((c, i) => ({
        key: c.key,
        name: c.name,
        title: c.name,
        count: fmtN(counts[i].photos),
        sub: plural(counts[i].locations.size, 'location'),
        zero: counts[i].photos === 0,
        ticked: !off.has(c.key),
        group: c.old ? "Old SPARC'd collections" : undefined,
      }))}
      onTick={(picked, on) => setFilters((f) => ({ ...f, people: tick(f.people, picked.map((r) => r.key), on) }))}
      onOnly={(r) => setFilters((f) => ({ ...f, people: only(listKeys(model, 'people'), [r.key]) }))}
    />
  );
}
