import * as pc from 'playcanvas';

/**
 * A small flock of birds circling high over the world, flapping and
 * gliding. Built from plain boxes (no model files), so they cost almost
 * nothing to draw, even on a headset. They roost at night.
 */
export class Birds {
  constructor(app, count = 9) {
    this.app = app;
    this.enabled = false;
    this.night = false;
    this.root = new pc.Entity('Birds');
    this.root.enabled = false;
    app.root.addChild(this.root);

    const material = new pc.StandardMaterial();
    material.diffuse = new pc.Color(0.12, 0.12, 0.14);
    material.update();
    const box = (parent, name, pos, scale) => {
      const e = new pc.Entity(name);
      e.addComponent('render', { type: 'box', castShadows: false, receiveShadows: false });
      e.render.meshInstances[0].material = material;
      e.setLocalPosition(...pos);
      e.setLocalScale(...scale);
      parent.addChild(e);
      return e;
    };

    this.birds = [];
    for (let i = 0; i < count; i++) {
      const bird = new pc.Entity(`Bird ${i + 1}`);
      box(bird, 'body', [0, 0, 0], [0.12, 0.1, 0.45]);
      // Each wing turns about the body's long axis, from a pivot at its root.
      const wings = [-1, 1].map((side) => {
        const pivot = new pc.Entity(side < 0 ? 'right wing' : 'left wing');
        bird.addChild(pivot);
        box(pivot, 'wing', [side * 0.3, 0, 0], [0.55, 0.02, 0.22]);
        return { pivot, side };
      });
      this.root.addChild(bird);
      this.birds.push({
        entity: bird,
        wings,
        radius: 14 + Math.random() * 22,
        height: 12 + Math.random() * 12,
        angle: Math.random() * Math.PI * 2,
        speed: (0.18 + Math.random() * 0.12) * (Math.random() < 0.5 ? 1 : -1),
        phase: Math.random() * Math.PI * 2,
        size: 0.8 + Math.random() * 0.5,
        centre: new pc.Vec3((Math.random() - 0.5) * 10, 0, (Math.random() - 0.5) * 10)
      });
    }
  }

  setEnabled(on) {
    this.enabled = !!on;
    this.refresh();
  }

  /** Birds only fly in daylight. */
  setTimeOfDay(hour) {
    this.night = hour < 5.5 || hour > 20;
    this.refresh();
  }

  refresh() {
    this.root.enabled = this.enabled && !this.night;
  }

  update(dt) {
    if (!this.root.enabled) return;
    const t = performance.now() / 1000;
    for (const b of this.birds) {
      b.angle += b.speed * dt;
      const x = b.centre.x + Math.cos(b.angle) * b.radius;
      const z = b.centre.z + Math.sin(b.angle) * b.radius;
      const y = b.height + Math.sin(t * 0.7 + b.phase) * 1.5;
      b.entity.setPosition(x, y, z);
      // Face along the circle, banking into the turn.
      const heading = Math.atan2(-Math.sin(b.angle) * Math.sign(b.speed), Math.cos(b.angle) * Math.sign(b.speed));
      b.entity.setEulerAngles(0, (heading * 180) / Math.PI, -12 * Math.sign(b.speed));
      b.entity.setLocalScale(b.size, b.size, b.size);
      // Flap for a while, then glide with the wings level.
      const flapping = Math.sin(t * 0.4 + b.phase) > -0.3;
      const flap = flapping ? Math.sin(t * 11 + b.phase) * 40 : 5;
      for (const w of b.wings) w.pivot.setLocalEulerAngles(0, 0, w.side * flap);
    }
  }

  destroy() {
    this.root.destroy();
  }
}
