// T401: the Tint probe set. Each entry is a whole GLSL fragment shader (fragment id
// `fragmentPass`, see crates/shader-compiler/src/fragment_template.rs for the fixed inputs).
//
//  - `tint-reject`: naga accepts it, WebGPU (Tint) rejects it. The error must land on the line that
//    carries `// @error` after the WGSL -> GLSL map.
//  - `compiler-reject`: our compiler refuses it (naga would have let it through silently); the
//    diagnostic must land on the `// @error` line.
//  - `accept`: the documented workaround for a reject above (or a shape that is fine as written).
//
// Re-run after an Electron update: `npm run test:tint-probes` (docs/references/tint-probes.md).
// Facts: docs/references/stage4-probes-s402.md.

export type ProbeExpect = 'tint-reject' | 'compiler-reject' | 'accept';

export interface Probe {
  name: string;
  expect: ProbeExpect;
  /** What breaks / what the workaround is. */
  note: string;
  glsl: string;
}

const PREV = 'texture(sampler2D(rrPrevTex, rrSmp), vUv)';

export const PROBES: Probe[] = [
  {
    name: 'if_sample',
    expect: 'tint-reject',
    note: 'implicit-LOD texture() inside an `if` on a varying',
    glsl: `void main() {
    vec3 c = vec3(0.0);
    if (vUv.x > 0.5) {
        c = ${PREV}.rgb; // @error
    }
    outColor = vec4(c, 1.0);
}
`,
  },
  {
    name: 'if_dfdx',
    expect: 'tint-reject',
    note: 'dFdx inside an `if` on a varying',
    glsl: `void main() {
    float e = 0.0;
    if (vUv.x > 0.5) {
        e = abs(dFdx(vUv.x)) * 100.0; // @error
    }
    outColor = vec4(vec3(e), 1.0);
}
`,
  },
  {
    name: 'if_fwidth',
    expect: 'tint-reject',
    note: 'fwidth inside an `if` on a varying',
    glsl: `void main() {
    float e = 0.0;
    if (vUv.y < 0.5) {
        e = fwidth(vUv.x) * 100.0; // @error
    }
    outColor = vec4(vec3(e), 1.0);
}
`,
  },
  {
    name: 'sample_in_map_loop',
    expect: 'tint-reject',
    note: 'texture() inside map(p), called in a loop whose break depends on the result (cross-function analysis)',
    glsl: `float map(vec2 p) {
    return texture(sampler2D(rrPrevTex, rrSmp), p).r; // @error
}
void main() {
    vec2 p = vUv;
    float d = 1.0;
    for (int i = 0; i < 16; i++) {
        d = map(p);
        if (d < 0.01) break;
        p += vec2(0.01);
    }
    outColor = vec4(vec3(d), 1.0);
}
`,
  },
  {
    name: 'sample_after_varying_break',
    expect: 'tint-reject',
    note: 'texture() in a loop body after a break that depends on a varying',
    glsl: `void main() {
    vec3 acc = vec3(0.0);
    for (int i = 0; i < 4; i++) {
        if (vUv.x * 4.0 < float(i)) break;
        acc += texture(sampler2D(rrPrevTex, rrSmp), vUv + vec2(float(i) * 0.01)).rgb; // @error
    }
    outColor = vec4(acc, 1.0);
}
`,
  },
  {
    name: 'sample_in_switch',
    expect: 'tint-reject',
    note: 'texture() inside a `switch` on a varying',
    glsl: `void main() {
    vec3 c = vec3(0.0);
    switch (int(vUv.x * 3.0)) {
        case 0:
            c = ${PREV}.rgb; // @error
            break;
        default:
            c = vec3(0.5);
            break;
    }
    outColor = vec4(c, 1.0);
}
`,
  },
  {
    name: 'std140_float_array',
    expect: 'compiler-reject',
    note: 'float[] in a std140 block: naga and Tint accept, the shader reads wrong data',
    glsl: `layout(std140, set = 1, binding = 0) uniform U {
    float weights[4]; // @error
};
void main() {
    outColor = vec4(weights[1]);
}
`,
  },
  {
    name: 'std140_vec2_array',
    expect: 'compiler-reject',
    note: 'vec2[] in a std140 block',
    glsl: `layout(std140, set = 1, binding = 0) uniform U {
    vec4 head;
    vec2 offsets[2]; // @error
};
void main() {
    outColor = vec4(offsets[1], head.xy);
}
`,
  },
  {
    name: 'if_sample_lod',
    expect: 'accept',
    note: 'workaround: textureLod(.., 0.0) (explicit LOD) inside the branch',
    glsl: `void main() {
    vec3 c = vec3(0.0);
    if (vUv.x > 0.5) {
        c = textureLod(sampler2D(rrPrevTex, rrSmp), vUv, 0.0).rgb;
    }
    outColor = vec4(c, 1.0);
}
`,
  },
  {
    name: 'if_sample_helper',
    expect: 'accept',
    note: 'workaround: the template helper rrPrevLod (explicit LOD) inside the branch',
    glsl: `void main() {
    vec3 c = vec3(0.0);
    if (vUv.x > 0.5) {
        c = rrPrevLod(vUv, 0.0).rgb;
    }
    outColor = vec4(c, 1.0);
}
`,
  },
  {
    name: 'if_sample_grad',
    expect: 'accept',
    note: 'workaround: derivatives in uniform flow, textureGrad inside the branch',
    glsl: `void main() {
    vec2 gx = dFdx(vUv);
    vec2 gy = dFdy(vUv);
    vec3 c = vec3(0.0);
    if (vUv.x > 0.5) {
        c = textureGrad(sampler2D(rrPrevTex, rrSmp), vUv, gx, gy).rgb;
    }
    outColor = vec4(c, 1.0);
}
`,
  },
  {
    name: 'hoisted_sample',
    expect: 'accept',
    note: 'workaround: sample once before the branch',
    glsl: `void main() {
    vec3 s = ${PREV}.rgb;
    vec3 c = vec3(0.0);
    if (vUv.x > 0.5) {
        c = s;
    }
    outColor = vec4(c, 1.0);
}
`,
  },
  {
    name: 'dfdx_hoisted',
    expect: 'accept',
    note: 'workaround: take the derivative before the branch',
    glsl: `void main() {
    float dx = dFdx(vUv.x);
    float e = 0.0;
    if (vUv.x > 0.5) {
        e = abs(dx) * 100.0;
    }
    outColor = vec4(vec3(e), 1.0);
}
`,
  },
  {
    name: 'discard_then_sample',
    expect: 'accept',
    note: 'fine as written: discard does not make the rest of the shader non-uniform (demote to helper)',
    glsl: `void main() {
    if (vUv.y < 0.05) {
        discard;
    }
    outColor = vec4(${PREV}.rgb, 1.0);
}
`,
  },
  {
    name: 'map_loop_lod',
    expect: 'accept',
    note: 'workaround: textureLod inside map(p) (the `map` slot shape)',
    glsl: `float map(vec2 p) {
    return textureLod(sampler2D(rrPrevTex, rrSmp), p, 0.0).r;
}
void main() {
    vec2 p = vUv;
    float d = 1.0;
    for (int i = 0; i < 16; i++) {
        d = map(p);
        if (d < 0.01) break;
        p += vec2(0.01);
    }
    outColor = vec4(vec3(d), 1.0);
}
`,
  },
  {
    name: 'sample_after_loop',
    expect: 'accept',
    note: 'fine as written: after the loop control flow is uniform again (shade at the hit point)',
    glsl: `void main() {
    vec2 p = vUv;
    for (int i = 0; i < 16; i++) {
        if (p.x > 0.9) break;
        p += vec2(0.01);
    }
    outColor = vec4(texture(sampler2D(rrPrevTex, rrSmp), p).rgb, 1.0);
}
`,
  },
  {
    name: 'std140_vec4_array',
    expect: 'accept',
    note: 'workaround: pack float / vec2 arrays into vec4 (element i = v[i / 4][i % 4])',
    glsl: `layout(std140, set = 1, binding = 0) uniform U {
    vec4 weightsPacked[1];
};
void main() {
    outColor = vec4(weightsPacked[0][1]);
}
`,
  },
];

/** 1-based line of the `// @error` marker in `glsl` (null when there is none). */
export function errorLine(glsl: string): number | null {
  const i = glsl.split('\n').findIndex((l) => l.includes('// @error'));
  return i < 0 ? null : i + 1;
}
