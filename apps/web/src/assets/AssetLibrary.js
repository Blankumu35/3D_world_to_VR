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

// People and animals: living things. They're `living: true`, which keeps
// them apart from objects in the library and the Things list, and lets
// them get back up when knocked over (physics.js). Anything that moves by
// itself (a rigged model, see AppManager.isLiving) counts as living too.
export const BEINGS = [
  { id: 'person', name: 'Man', icon: '👨', url: '/assets/objects/low_poly_person.glb', type: 'object', living: true },
  // Learns to walk by itself when added (server/generate/autoRig.js).
  { id: 'super-human', name: 'Super Human', icon: '🦸‍♂️', url: '/assets/objects/super_human.glb', type: 'object', living: true, powers: ['fly', 'strength', 'jump'] },
  // Animated (Survey / Walk / Run): stands, and walks when it's the player.
  { id: 'fox', name: 'Fox', icon: '🦊', url: '/assets/objects/fox.glb', type: 'object', living: true },
  // Walk up to it as the player and press E to open the guide's chat.
  {
    id: 'guide', name: 'Guide', icon: '🧑‍🏫', url: '/assets/objects/low_poly_person.glb', type: 'object', living: true,
    interaction: { label: 'Talk to the guide', action: { type: 'guide' } }
  },
  // People from Sketchfab (CC-BY, see README Credits), prepared with
  // tools/prepare-model.mjs. They learn to walk by themselves when added.
  { id: 'woman-purple', name: 'Woman in purple', icon: '👩🏾', url: '/assets/objects/woman_purple_top.glb', type: 'object', living: true },
  { id: 'woman-white', name: 'Woman in white', icon: '👩🏻', url: '/assets/objects/woman_casual.glb', type: 'object', living: true },
  { id: 'woman-check', name: 'Woman in check', icon: '👩', url: '/assets/objects/woman_checked_top.glb', type: 'object', living: true },
  { id: 'woman-hijab', name: 'Woman in hijab', icon: '🧕', url: '/assets/objects/woman_hijab.glb', type: 'object', living: true },
  { id: 'woman-red', name: 'Woman in red', icon: '👩🏼', url: '/assets/objects/woman_office.glb', type: 'object', living: true },
  { id: 'young-man', name: 'Young man', icon: '👨🏿', url: '/assets/objects/young_man_hoodie.glb', type: 'object', living: true },
  { id: 'old-man', name: 'Old man', icon: '👴', url: '/assets/objects/old_man_suit.glb', type: 'object', living: true },
  // Made with the editor's own AI (Make), then built in.
  { id: 'spongebob', name: 'Spongebob', icon: '🧽', url: '/assets/objects/spongebob.glb', type: 'object', living: true },
];

export const OBJECTS = [
  { id: 'car', name: 'Car', icon: '🚗', url: '/assets/objects/old_rusty_car.glb', type: 'object', vehicle: true },
  // Made with the editor's own AI (Make), then built in. `preset` is the
  // size and turn they were kept at (scaleLevel as in the size slider).
  { id: 'robot', name: 'Robot', icon: '🤖', url: '/assets/objects/robot.glb', type: 'object', preset: { scaleLevel: 60, rotation: [0, 0, 0] } },
  { id: 'treehouse', name: 'Treehouse', icon: '🌳', url: '/assets/objects/treehouse.glb', type: 'object' },
  //{ id: 'house', name: 'House', icon: '🏠', url: '/assets/objects/house.glb', type: 'object' },
  //{ id: 'rock', name: 'Rock', icon: '🪨', url: '/assets/objects/rock.glb', type: 'object' },
  //{ id: 'lamp', name: 'Lamp', icon: '💡', url: '/assets/objects/lamp.glb', type: 'object' },
  //{ id: 'bench', name: 'Bench', icon: '🪑', url: '/assets/objects/bench.glb', type: 'object' },
];

export const ENVIRONMENTS = [
      { id: 'school', name: 'School', icon: '🌱', url: '/assets/environments/american_school_classroom_interior_high-poly.glb', type: 'environment' },
      { id: 'city',   name: 'City',   icon: '🏙️', url: '/assets/environments/city/scene.gltf', type: 'environment' },
      // Places from Sketchfab (CC-BY, see README Credits).
      { id: 'park', name: 'Park', icon: '🌳', url: '/assets/environments/city_park.glb', type: 'environment' },
      { id: 'farm', name: 'Farm', icon: '🚜', url: '/assets/environments/farm.glb', type: 'environment' },
      { id: 'apartment', name: 'Apartment', icon: '🛋️', url: '/assets/environments/apartment.glb', type: 'environment' },
      { id: 'skatepark', name: 'Skatepark', icon: '🛹', url: '/assets/environments/skatepark.glb', type: 'environment' },
      { id: 'campsite', name: 'Campsite', icon: '🏕️', url: '/assets/environments/campfire.glb', type: 'environment' },
 // { id: 'grass-field', name: 'Grass Field', icon: '🌱', url: '/assets/environments/grass-field.glb', type: 'environment' },
 // { id: 'desert', name: 'Desert', icon: '🏜️', url: '/assets/environments/desert.glb', type: 'environment' },
 // { id: 'space', name: 'Space', icon: '🌌', url: '/assets/environments/space.glb', type: 'environment' },
 // { id: 'snow', name: 'Snow', icon: '❄️', url: '/assets/environments/snow.glb', type: 'environment' },
];

export function getLibraryFor(tab) {
  if (tab === 'environments') return ENVIRONMENTS;
  if (tab === 'beings') return BEINGS;
  return OBJECTS;
}

/** Looks up a built-in library item by id, across both tabs. */
export function getAssetById(id) {
  return [...BEINGS, ...OBJECTS, ...ENVIRONMENTS].find((item) => item.id === id) || null;
}