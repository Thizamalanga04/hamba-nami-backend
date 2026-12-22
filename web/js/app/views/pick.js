/* Choose on map: move the map until the cross is on the spot; the panel names the street under it. */
import { $ } from '../../shared/dom.js';
import { confirmPick } from '../actions.js';
import { pickPadding } from '../camera.js';
import { getMap, placeName } from '../mapview.js';
import { focusOnOpen, onLeave } from '../nav.js';
import { registerView } from '../render.js';
import { inArea } from '../gps.js';
import { S } from '../state.js';

const CONFIRM_LABEL = { to: 'Set destination', from: 'Set start', home: 'Save as Home', work: 'Save as Work' };

/** Name the spot under the cross (called when the map stops moving). */
export function namePickedSpot() {
  const m = getMap();
  if (!m || S.view !== 'pick') return;
  const c = m.getCenter();
  /** @type {import('../../geo.js').LngLat} */
  const p = [c.lng, c.lat];
  const { road, area } = placeName(p);
  S.pick.p = p;
  S.pick.label = road ? road + (area ? `, ${area}` : '') : `Pin${area ? ` in ${area}` : ''}`;
  $('pickName').textContent = road || 'Dropped pin';
  $('pickSub').textContent = inArea(p) ? area || 'Durban south' : 'Outside the area Hamba nami covers';
}

registerView('pick', () => {
  $('pickYes').textContent = CONFIRM_LABEL[S.pick.for];
  if (!S.pick.p) {
    // the cross sits in the middle of the part of the map you can see: keep the map's centre there too
    pickPadding(true);
    namePickedSpot();
  }
});
onLeave('pick', () => pickPadding(false));

focusOnOpen('pick', () => $('pickYes'));

export const pickActions = {
  'pick-confirm'() {
    confirmPick();
  },
};
