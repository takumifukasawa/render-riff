// F1 demo, use case 1: MIDI / params-driven motion.
// Put `MIDI Mover` on an entity: a MIDI control (CC) lifts it. Turn knob 1 of the controller
// (channel 1, CC 16), or with the MIDI section's Keyboard device on, press 1..9 / 0 in the Game view.
import { defineComponent, prop } from 'render-riff';
import { cc } from 'render-riff/midi';

export const MidiMover = defineComponent({
  id: 'midiMover',
  props: {
    // which control moves the entity (as the MIDI panel numbers them)
    channel: prop.number({ default: 1, min: 1, max: 16, step: 1 }),
    controller: prop.number({ default: 16, min: 0, max: 127, step: 1 }),
    // how high the control at 127 lifts it, in metres. A prop is Animatable: bind it to a param
    // in the inspector and the params panel (or another CC through the param) scales the motion.
    height: prop.number({ default: 2 }),
  },
  update(self) {
    // cc() is 0..1, the same value for every script during this frame
    const v = cc(Math.round(self.props.channel), Math.round(self.props.controller));
    const [x, , z] = self.entity.transform.t;
    // a write goes to the Play-time override: Stop gives the authored position back
    self.entity.transform.t = [x, v * self.props.height, z];
  },
});
