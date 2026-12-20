// F1 demo, use case 2: one component driving others.
// On every MIDI note (keys J K L ; with the Keyboard device on) it turns the camera's Orbit by
// `step` degrees and bursts particles from a VFX.
import { defineComponent, prop, Entity, Orbit } from 'render-riff';
import { notes } from 'render-riff/midi';
import { burst } from 'render-riff/vfx';

export const OrbitConductor = defineComponent({
  id: 'orbitConductor',
  props: {
    // ref(Orbit): the inspector lists only entities with an Orbit; the script gets that Orbit
    orbit: prop.ref(Orbit),
    // ref(Entity): any entity; burst() uses its VFX (Particles) component
    sparks: prop.ref(Entity),
    step: prop.number({ default: 30 }),
    // particles per note at full velocity
    count: prop.number({ default: 2000, min: 0 }),
  },
  update(self) {
    for (const n of notes()) {
      if (n.type !== 'on') continue;
      const orbit = self.props.orbit;
      // another component's props are writable like your own: the Orbit reads the new yaw this
      // frame, the inspector shows it as "Driven by script", Stop drops the change
      if (orbit) orbit.props.yaw = (orbit.props.yaw + self.props.step) % 360;
      // an action data cannot express is a module function (no-op with a Console warning when
      // the ref is empty or not a VFX)
      burst(self.props.sparks, Math.round(self.props.count * n.velocity));
    }
  },
});
