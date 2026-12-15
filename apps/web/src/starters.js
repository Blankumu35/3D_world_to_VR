// Ready-made worlds to start from (WelcomeDialog). Each is an ordinary saved
// world (shared/scene/starters/*.world.json, checked by the unit tests)
// with a picture in public/starters/. To make another: build it in the
// editor, Save to file, put the file there and add it below.
import cityDrive from '../../../shared/scene/starters/city-drive.world.json';
import classroom from '../../../shared/scene/starters/classroom.world.json';
import foxMeadow from '../../../shared/scene/starters/fox-meadow.world.json';
import snowDay from '../../../shared/scene/starters/snow-day.world.json';

export const STARTERS = [
  {
    id: 'city-drive',
    name: 'City drive',
    blurb: 'A street corner with a car to drive.',
    image: '/starters/city-drive.jpg',
    scene: cityDrive
  },
  {
    id: 'classroom',
    name: 'Classroom',
    blurb: 'Walk up to the guide and press E to talk.',
    image: '/starters/classroom.jpg',
    scene: classroom
  },
  {
    id: 'fox-meadow',
    name: 'Fox meadow',
    blurb: 'An open field with foxes wandering about.',
    image: '/starters/fox-meadow.jpg',
    scene: foxMeadow
  },
  {
    id: 'snow-day',
    name: 'Snow day',
    blurb: 'Falling snow, a fox and an old car.',
    image: '/starters/snow-day.jpg',
    scene: snowDay
  }
];
