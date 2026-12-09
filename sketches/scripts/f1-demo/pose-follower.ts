// F1 demo, use case 3: reading the iPhone pose.
// Moves the `target` entity with the iPhone (live, or a recorded clip playing): the target sits at
// the phone's position plus `offset`, turned like the phone. Without a pose it stays where it is.
import { defineComponent, prop, Entity } from 'render-riff';
import { getPose } from 'render-riff/iphone';

export const PoseFollower = defineComponent({
  id: 'poseFollower',
  props: {
    target: prop.ref(Entity),
    // world-space offset from the phone, in metres
    offset: prop.vec3({ default: [0, 0, -1] }),
  },
  update(self) {
    const target = self.props.target;
    // the pose of this frame (every script reads the same sample), null before the first one
    const pose = getPose();
    if (!target || !pose) return;
    const [ox, oy, oz] = self.props.offset;
    const [px, py, pz] = pose.position;
    target.transform.t = [px + ox, py + oy, pz + oz];
    target.transform.r = [pose.rotation[0], pose.rotation[1], pose.rotation[2]];
  },
});
