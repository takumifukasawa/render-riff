# F1 demo: project scripts

Open the scene `scenes/f1-demo.scene.json` (Project panel, or Open Scene in the palette) and press
Play. Three short project scripts show the three things F1 scripts are for. Each file is commented
as an example to copy.

| Script               | Component id     | On entity     | What it shows                                                                                                                                                     |
| -------------------- | ---------------- | ------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `midi-mover.ts`      | `midiMover`      | MIDI Cube     | MIDI / params-driven motion: CC 16 on channel 1 lifts the cube (`render-riff/midi` `cc`); `height` can be bound to a param.                                       |
| `orbit-conductor.ts` | `orbitConductor` | Conductor     | Driving another component: on each MIDI note it turns the Main Camera's Orbit (`ref(Orbit)`, writes `yaw`) and bursts the Sparks VFX (`render-riff/vfx` `burst`). |
| `pose-follower.ts`   | `poseFollower`   | Pose Follower | Reading the iPhone pose: moves Pose Cube to the phone's position plus `offset`, turned like the phone (`render-riff/iphone` `getPose`).                           |

## Without hardware

- MIDI: the MIDI tab (right-hand dock) > Keyboard device on, then click the Game view and press keys.
  `1`..`9`, `0` set CC 16 (0 .. 127): the MIDI Cube moves up. `J` `K` `L` `;` play notes: the
  camera turns 30 degrees and Sparks bursts.
- iPhone: double-click a clip in the Project panel's "Recordings (app data)" folder (it plays in a
  loop), or connect the phone; without a phone or a clip the Pose
  Cube stays where it is authored. Particles (Sparks) spawn only while a capture is live.

Stop gives every value back (the scripts write the Play-time override, never the scene file).
VS Code checks the scripts against `.render-riff/types/`, which the app writes when it opens the
project.
