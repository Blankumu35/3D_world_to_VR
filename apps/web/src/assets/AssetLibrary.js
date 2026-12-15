// Sample asset manifest for the drag-and-drop library panel.
//
// Each entry needs: id, name, icon (emoji shown on the card as a lightweight
// thumbnail — swap for a real image later by adding a `thumbnail` field and
// rendering it in AssetLibraryPanel), url (path to the .glb, typically under
// apps/web/public/assets/), and type ('object' | 'environment').
//
// Only `car.glb` exists in public/assets today — the rest are placeholders
// so you can see the two-tab layout; drop real .glb files into
// public/assets/objects/ and public/assets/environments/ and update the
// urls below (or fetch this list from the server instead of hardcoding it).

export const OBJECTS = [
  { id: 'car', name: 'Car', icon: '🚗', url: '/assets/objects/old_rusty_car.glb', type: 'object', vehicle: true },
  { id: 'person', name: 'Man', icon: '👨', url: '/assets/objects/low_poly_person.glb', type: 'object' },
  // Learns to walk by itself when added (server/generate/autoRig.js).
  { id: 'super-human', name: 'Super Human', icon: '🦸‍♂️', url: '/assets/objects/super_human.glb', type: 'object' },
  // Animated (Survey / Walk / Run): stands, and walks when it's the player.
  { id: 'fox', name: 'Fox', icon: '🦊', url: '/assets/objects/fox.glb', type: 'object' },
  // Walk up to it as the player and press E to open the guide's chat.
  {
    id: 'guide', name: 'Guide', icon: '🧑‍🏫', url: '/assets/objects/low_poly_person.glb', type: 'object',
    interaction: { label: 'Talk to the guide', action: { type: 'guide' } }
  },
  //{ id: 'house', name: 'House', icon: '🏠', url: '/assets/objects/house.glb', type: 'object' },
  //{ id: 'rock', name: 'Rock', icon: '🪨', url: '/assets/objects/rock.glb', type: 'object' },
  //{ id: 'lamp', name: 'Lamp', icon: '💡', url: '/assets/objects/lamp.glb', type: 'object' },
  //{ id: 'bench', name: 'Bench', icon: '🪑', url: '/assets/objects/bench.glb', type: 'object' },
];

export const ENVIRONMENTS = [
      { id: 'school', name: 'School', icon: '🌱', url: '/assets/environments/american_school_classroom_interior_high-poly.glb', type: 'environment' },
      { id: 'city',   name: 'City',   icon: '🏙️', url: '/assets/environments/city/scene.gltf', type: 'environment' },
 // { id: 'grass-field', name: 'Grass Field', icon: '🌱', url: '/assets/environments/grass-field.glb', type: 'environment' },
 // { id: 'desert', name: 'Desert', icon: '🏜️', url: '/assets/environments/desert.glb', type: 'environment' },
 // { id: 'space', name: 'Space', icon: '🌌', url: '/assets/environments/space.glb', type: 'environment' },
 // { id: 'snow', name: 'Snow', icon: '❄️', url: '/assets/environments/snow.glb', type: 'environment' },
];

export function getLibraryFor(tab) {
  return tab === 'environments' ? ENVIRONMENTS : OBJECTS;
}

/** Looks up a built-in library item by id, across both tabs. */
export function getAssetById(id) {
  return [...OBJECTS, ...ENVIRONMENTS].find((item) => item.id === id) || null;
}