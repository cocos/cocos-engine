// Browser-side GPU regression harness; decal-rendering.test.js injects the compiled effect.
const result = document.getElementById('result');
try {
  const gl = document.createElement('canvas').getContext('webgl2');
  if (!gl) throw new Error('WebGL2 unavailable');
  gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
  const compile = (type, source) => {
    const shader = gl.createShader(type);
    gl.shaderSource(shader, '#version 300 es\n' + source); gl.compileShader(shader);
    if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(shader));
    return shader;
  };
  const programs = effect.shaders.map(s => {
    const p = gl.createProgram();
    const prefix = '#define LANDSCAPE_HEIGHT_UNORM 0\n#define LANDSCAPE_VT_COMPACT 0\n#define LANDSCAPE_TRIPLANAR 0\n';
    gl.attachShader(p, compile(gl.VERTEX_SHADER, prefix + s.glsl3.vert));
    gl.attachShader(p, compile(gl.FRAGMENT_SHADER, prefix + s.glsl3.frag)); gl.linkProgram(p);
    if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(p));
    return p;
  });
  const p = programs[0]; gl.useProgram(p);
  const vao = gl.createVertexArray(); gl.bindVertexArray(vao);
  const buffer = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([0,0,1,0,0,1,0,1,1,0,1,1]), gl.STATIC_DRAW);
  const pos = gl.getAttribLocation(p,'a_position'); gl.enableVertexAttribArray(pos); gl.vertexAttribPointer(pos,2,gl.FLOAT,false,0,0);
  gl.vertexAttrib4f(gl.getAttribLocation(p,'a_vtPage'),0,0,0,0);
  gl.vertexAttrib4f(gl.getAttribLocation(p,'a_vtSource'),0,0,1,0);
  const region = gl.getAttribLocation(p,'a_vtRegion');
  const ubo = gl.createBuffer(); gl.bindBufferBase(gl.UNIFORM_BUFFER,0,ubo);
  gl.uniformBlockBinding(p,gl.getUniformBlockIndex(p,'Constants'),0);
  const constants = new Float32Array(2328);
  const blockBytes = gl.getActiveUniformBlockParameter(p, gl.getUniformBlockIndex(p, 'Constants'), gl.UNIFORM_BLOCK_DATA_SIZE);
  if (blockBytes !== constants.byteLength || blockBytes > 16384) throw new Error('Unexpected compose uniform block size: ' + blockBytes);
  constants.set([1,1,0,1],0);
  constants.set([1,1,0,0],132);
  constants.set([1,3,2,0],136);
  const tex = (name,unit,target) => {
    gl.activeTexture(gl.TEXTURE0+unit); const t=gl.createTexture(); gl.bindTexture(target,t);
    gl.texParameteri(target,gl.TEXTURE_MIN_FILTER,gl.NEAREST); gl.texParameteri(target,gl.TEXTURE_MAG_FILTER,gl.NEAREST);
    gl.texParameteri(target,gl.TEXTURE_WRAP_S,gl.CLAMP_TO_EDGE); gl.texParameteri(target,gl.TEXTURE_WRAP_T,gl.CLAMP_TO_EDGE);
    gl.uniform1i(gl.getUniformLocation(p,name),unit); return t;
  };
  const splat=tex('splatmap',0,gl.TEXTURE_2D_ARRAY);
  const colors=Array.from({length:8},(_,i)=>[32+i*27,220-i*23,50+i*17,i%2?255:0]);
  const normals=Array.from({length:8},(_,i)=>[128,128,20+i*25,230-i*20]);
  const ah=tex('albedoHeightMap',1,gl.TEXTURE_2D_ARRAY); gl.texImage3D(gl.TEXTURE_2D_ARRAY,0,gl.RGBA8,1,1,8,0,gl.RGBA,gl.UNSIGNED_BYTE,new Uint8Array(colors.flat()));
  const nra=tex('normalRoughnessAOMap',2,gl.TEXTURE_2D_ARRAY); gl.texImage3D(gl.TEXTURE_2D_ARRAY,0,gl.RGBA8,1,1,8,0,gl.RGBA,gl.UNSIGNED_BYTE,new Uint8Array(normals.flat()));
  const biomeTexture = tex('globalColorMap',3,gl.TEXTURE_2D);
  gl.texImage2D(gl.TEXTURE_2D,0,gl.RGBA8,1,1,0,gl.RGBA,gl.UNSIGNED_BYTE,new Uint8Array([255,255,255,255]));
  const decalColor=tex('decalAlbedoMap',4,gl.TEXTURE_2D_ARRAY);gl.texImage3D(gl.TEXTURE_2D_ARRAY,0,gl.RGBA8,1,1,32,0,gl.RGBA,gl.UNSIGNED_BYTE,new Uint8Array(Array.from({length:32},()=>[50,25,10,128]).flat()));
  tex('decalNormalMap',5,gl.TEXTURE_2D_ARRAY);gl.texImage3D(gl.TEXTURE_2D_ARRAY,0,gl.RGBA8,1,1,32,0,gl.RGBA,gl.UNSIGNED_BYTE,new Uint8Array(Array.from({length:32},()=>[190,90,128,255]).flat()));
  const decalIndices=tex('decalIndexMap',9,gl.TEXTURE_2D);
  const indexBytes=Uint8Array.from({length:512*2*4},(_,i)=>i%2===0?(Math.floor(i/2)%512)&255:Math.floor((Math.floor(i/2)%512)/256));
  gl.texImage2D(gl.TEXTURE_2D,0,gl.RGBA8,256,4,0,gl.RGBA,gl.UNSIGNED_BYTE,indexBytes);
  tex('terrainNormalMap',10,gl.TEXTURE_2D_ARRAY);gl.texImage3D(gl.TEXTURE_2D_ARRAY,0,gl.RG8,1,1,1,0,gl.RG,gl.UNSIGNED_BYTE,new Uint8Array([128,128]));
  tex('sourceMap',11,gl.TEXTURE_2D);gl.texImage2D(gl.TEXTURE_2D,0,gl.RGBA32F,16,4,0,gl.RGBA,gl.FLOAT,new Float32Array(Array.from({length:64},()=>[0,0,1,0]).flat()));
  const fb=gl.createFramebuffer(); gl.bindFramebuffer(gl.FRAMEBUFFER,fb);
  gl.activeTexture(gl.TEXTURE0+6);
  for(let i=0;i<2;i++) { const t=gl.createTexture(); gl.bindTexture(gl.TEXTURE_2D,t); gl.texImage2D(gl.TEXTURE_2D,0,gl.RGBA8,2,2,0,gl.RGBA,gl.UNSIGNED_BYTE,null); gl.framebufferTexture2D(gl.FRAMEBUFFER,gl.COLOR_ATTACHMENT0+i,gl.TEXTURE_2D,t,0); }
  gl.drawBuffers([gl.COLOR_ATTACHMENT0,gl.COLOR_ATTACHMENT1]);
  if(gl.checkFramebufferStatus(gl.FRAMEBUFFER)!==gl.FRAMEBUFFER_COMPLETE) throw new Error('Incomplete framebuffer');
  gl.viewport(0,0,1,1);
  const pack=([a,b,w,hole=0])=>a|(b<<5)|(w<<10)|(hole<<15);
  const render=(pairs,{strength=1,scale=1,x=.5,y=.5,span=1,atlasCount=1,slot=0,sourceX=0,sourceY=0,sourceSize=1,sourceLayer=0,influence=1}={})=>{
    constants[0]=atlasCount;gl.viewport(0,0,atlasCount,atlasCount);
    gl.vertexAttrib4f(gl.getAttribLocation(p,'a_vtPage'),slot,constants[2196],0,0);
    gl.vertexAttrib4f(gl.getAttribLocation(p,'a_vtSource'),sourceX,sourceY,sourceSize * 128,sourceLayer);
    gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D_ARRAY,splat);
    // Embed the test cell in a production-size tile; extend its outer corners.
    const packed = pairs.map(pack);
    const samples = new Uint16Array(129 * 129);
    for (let z = 0; z < 129; ++z) {
      for (let x = 0; x < 129; ++x) {
        samples[z * 129 + x] = packed[Math.min(z, 1) * 2 + Math.min(x, 1)];
      }
    }
    gl.texImage3D(gl.TEXTURE_2D_ARRAY,0,gl.R16UI,129,129,1,0,gl.RED_INTEGER,gl.UNSIGNED_SHORT,samples);
    for (let i = 0; i < 32; i++) {
      constants.set([scale, Array.isArray(influence) ? influence[i % influence.length] : influence, 0, 0], 4 + i * 4);
    }
    constants[136]=strength;
    gl.bindBuffer(gl.UNIFORM_BUFFER,ubo);
    gl.bufferData(gl.UNIFORM_BUFFER,constants,gl.DYNAMIC_DRAW);
    gl.vertexAttrib4f(region,x-span*.5,y-span*.5,span,0); gl.drawArrays(gl.TRIANGLES,0,6);
    const output=[]; for(let i=0;i<2;i++){gl.readBuffer(gl.COLOR_ATTACHMENT0+i);const b=new Uint8Array(4);gl.readPixels(slot%atlasCount,Math.floor(slot/atlasCount),1,1,gl.RGBA,gl.UNSIGNED_BYTE,b);output.push(...b);}
    if(gl.getError()!==gl.NO_ERROR) throw new Error('WebGL error');
    return output;
  };
  let checks=0;
  const close=(a,b,label,tolerance=2)=>{if(a.some((v,i)=>Math.abs(v-b[i])>tolerance))throw new Error(label+': '+a+' vs '+b);checks++;};
  const expected=(pairs,x=.5,y=.5)=>{
    const spatial = x + y <= 1 ? [1-x-y, x, y, 0] : [0, 1-y, 1-x, x+y-1];
    const w = new Array(8).fill(0);
    pairs.forEach(([a,b,t],i)=>{w[a]+=spatial[i]*(1-t/31);w[b]+=spatial[i]*t/31;});
    const materialChannel=c=>w.reduce((s,t,i)=>s+t*normals[i][c],0);
    return [0,1,2].map(c=>255*w.reduce((s,t,i)=>s+t*(colors[i][c]/255)**2,0))
      .concat(materialChannel(3),128,255,128,materialChannel(2));
  };
  const repeat=p=>[p,p,p,p];
  close(render(repeat([0,1,0])),expected(repeat([0,0,0])),'pure bottom');
  close(render(repeat([1,0,31])),expected(repeat([0,0,0])),'pure top');
  close(render(repeat([3,3,14])),expected(repeat([3,3,14])),'identical IDs');
  const pairs=[[0,1,7],[1,2,14],[0,2,22],[2,0,27]];
  close(render(pairs,{strength:0}),expected(pairs),'disabled height blend');
  close(render(pairs.map(v=>[...v,1]),{strength:0}),render(pairs,{strength:0}),'hole bit never changes VT material weight',0);
  close(render(pairs,{scale:64}),render(pairs),'height blending retained at coarse footprint');
  close(render(repeat([0,1,16])),expected(repeat([1,1,31])),'higher material covers lower');
  close(render(repeat([0,1,16])),render(repeat([1,0,15])),'pair reversal');
  const repeated = [[0,1,31],[0,1,31],[0,2,10],[3,0,25]];
  close(render(repeated,{strength:0}),expected(repeated),'first duplicate has zero weight');
  close(render(repeated,{x:0,y:0}),expected(repeat([1,1,0])),'zero spatial weights');
  // Both cells share the right/left edge but have unrelated outer corners.
  const left=[[0,2,10],[0,1,16],[1,2,20],[1,2,14]];
  const right=[[0,1,16],[0,2,2],[1,2,14],[0,2,30]];
  close(render(left,{x:1,y:.37}),render(right,{x:0,y:.37}),'shared cell edge');
  let seed=83;const rand=()=>{seed=(Math.imul(seed,1664525)+1013904223)>>>0;return seed/4294967296;};
  for(let n=0;n<100;n++){
    const q=Array.from({length:4},()=>[[0,2,7][Math.floor(rand()*3)],[0,2,7][Math.floor(rand()*3)],Math.floor(rand()*32)]);
    const x=rand(),y=rand();
    close(render(q,{strength:0,x,y}),expected(q,x,y),'random linear recovery '+n);
    close(render(q,{scale:64,x,y}),render(q,{x,y}),'random distance independence '+n);
    const swapped=q.map(([a,b,w])=>[b,a,31-w]);
    close(render(q,{x,y}),render(swapped,{x,y}),'random pair symmetry '+n);
  }

  // B-C is shared; changing D cannot affect ABC, and changing A cannot affect BCD.
  const a = [[0,1,15],[1,2,10],[0,2,25],[6,7,5]];
  const b = a.map(v => v.slice());
  b[3] = [3,4,30];
  close(render(a, {x:.25, y:.25}), render(b, {x:.25, y:.25}), 'ABC ignores D', 0);
  a[0] = [5,6,10];
  b[0] = [3,4,0];
  a[3] = [0,1,16];
  b[3] = [0,1,16];
  close(render(a, {x:.75, y:.75}), render(b, {x:.75, y:.75}), 'BCD ignores A', 0);
  const pureCorners = [[0,0,0],[1,1,0],[2,2,0],[3,3,0]];
  close(render(pureCorners, {strength:0, x:.5, y:.5}), expected(pureCorners), 'B-C midpoint uses only B C');
  close(render(pureCorners, {strength:0, x:.2, y:.3}), expected(pureCorners,.2,.3), 'ABC barycentric weights');
  close(render(pureCorners, {strength:0, x:.8, y:.7}), expected(pureCorners,.8,.7), 'BCD barycentric weights');
  for (const [x,y] of [[0,0],[1,0],[0,1],[1,1]]) {
    close(render(pureCorners, {strength:0,x,y}), expected(pureCorners,x,y), 'corner '+x+','+y);
  }
  const diagonal=[[0,1,6],[1,2,15],[0,2,22],[0,1,26]];
  close(render(diagonal,{x:.49999,y:.5}),render(diagonal,{x:.50001,y:.5}),'diagonal continuity');


  // Exercise modulation and coverage through the actual VT composition shader.
  const setBiomeColor = (color, strength, alpha = 255) => {
    gl.activeTexture(gl.TEXTURE3);
    gl.bindTexture(gl.TEXTURE_2D, biomeTexture);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array([...color, alpha]));
    constants[134] = strength;
  };
  const biomeBase = render(repeat([0, 0, 0]));
  const modulation = [160, 112, 96];
  setBiomeColor(modulation, 0);
  close(render(repeat([0, 0, 0])), biomeBase, 'zero strength preserves all channels', 0);
  setBiomeColor([128, 128, 128], 1);
  close(render(repeat([0, 0, 0])), biomeBase, 'neutral UNORM data preserves all channels', 0);
  setBiomeColor(modulation, 1, 0);
  close(render(repeat([0, 0, 0])), biomeBase, 'zero alpha preserves all channels', 0);
  setBiomeColor(modulation, 1);
  close(render(repeat([0, 0, 0]), {influence: 0}), biomeBase, 'protected material preserves all channels', 0);
  for (const id of [0, 2, 7]) {
    const shaded = render(repeat([id, id, 0]));
    const base = expected(repeat([id, id, 0]));
    const target = base.slice(0, 3).map((v, c) => Math.min(255, v * modulation[c] / 128));
    close(shaded.slice(0, 3), target, 'material modulation ' + id);
    close(shaded.slice(3), base.slice(3), 'modulation preserves normal roughness AO ' + id);
  }
  close(render(left, {x: 1, y: .37}), render(right, {x: 0, y: .37}), 'biome shared tile edge');
  close(render(diagonal, {x: .49999, y: .5}), render(diagonal, {x: .50001, y: .5}), 'biome diagonal continuity');
  setBiomeColor(modulation, 0.5, 128);
  close(render(repeat([0, 0, 0]), {influence: 0.5}).slice(0, 3),
    biomeBase.slice(0, 3).map((v, c) => v * (1 + (modulation[c] / 128 - 1) * 0.5 * 128 / 255 * 0.5)),
    'global strength, alpha and material influence multiply');
  // Check per-material masking before blending (an averaged mask would tint the protected layer).
  setBiomeColor(modulation, 1);
  const blend = 15 / 31;
  const mixedTarget = [0, 1, 2].map(c => 255 * (
    (colors[0][c] / 255) ** 2 * (1 - blend)
    + Math.min(1, (colors[1][c] / 255) ** 2 * modulation[c] / 128) * blend));
  close(render(repeat([0, 1, 15]), {strength: 0, influence: [0, 1]}).slice(0, 3), mixedTarget,
    'protected and modulated material blend');
  for (const value of [0, 32, 128, 240, 255]) {
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D_ARRAY, ah);
    gl.texSubImage3D(gl.TEXTURE_2D_ARRAY, 0, 0, 0, 0, 1, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array([value, value, value, 0]));
    for (const tint of [0, 128, 255]) {
      setBiomeColor([tint, tint, tint], 1);
      const target = Math.min(255, value * value / 255 * tint / 128);
      close(render(repeat([0, 0, 0])).slice(0, 3), [target, target, target], 'bounded gain at color endpoints');
    }
  }
  gl.activeTexture(gl.TEXTURE1);
  gl.bindTexture(gl.TEXTURE_2D_ARRAY, ah);
  gl.texSubImage3D(gl.TEXTURE_2D_ARRAY, 0, 0, 0, 0, 1, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array(colors[0]));
  setBiomeColor([128, 128, 128], 0);

  const plain=render(repeat([0,0,0]));
  constants.set([0,0,1,0],148);
  constants[2196]=1;
  const overlay=render(repeat([0,0,0]));
  close(overlay.slice(0,3),plain.slice(0,3).map((v,i)=>v*(1-128/255)+[50,25,10][i]),'premultiplied decal color');
  close([overlay[7],overlay[3]],[plain[7]*(1-128/255)+128*128/255,plain[3]*(1-128/255)+255*128/255],'decal roughness/AO');
  close(render(repeat([0,0,0]),{x:-.1}),plain,'outside decal coverage unchanged',0);
  close(render(repeat([0,0,0]),{x:1.1}),plain,'opposite decal edge unchanged',0);
  if(overlay[4]<=plain[4]||overlay[6]<=plain[6])throw Error('Decal normal direction lost');
  checks++;

  // Ground-color modulation must retain the underlying material's hue.
  constants[2200]=1;
  const modulated=render(repeat([0,0,0]));
  close(modulated.slice(0,3),plain.slice(0,3).map((v,i)=>v*(1-128/255+[50,25,10][i]/255)),'imprint preserves ground color');
  constants[2200]=0;
  // A constant one-texel coverage map must not limit repeated material detail.
  {
  constants[2201]=2;
  constants[2202]=3; // material IDs 1 and 2, encoded +1
  const detail=render(repeat([0,0,0]));
  const weight=128/255,alpha=128/255;
  close(detail.slice(0,3),plain.slice(0,3).map((v,c)=>v*(1-alpha)+255*alpha*((colors[1][c]/255)**2*(1-weight)+(colors[2][c]/255)**2*weight)),'tiled decal color and alpha');
  close([detail[7],detail[3]],[7,3].map((at,i)=>plain[at]*(1-alpha)+(normals[1][i+2]*(1-weight)+normals[2][i+2]*weight)*alpha),'tiled decal roughness and AO');
  const stripes=new Uint8Array(8*8*4);
  for(let layer=0;layer<8;layer++)for(let x=0;x<8;x++)stripes.set(layer===1||layer===2?[x%2*255,x%2*255,x%2*255,0]:colors[layer],(layer*8+x)*4);
  gl.activeTexture(gl.TEXTURE1);gl.bindTexture(gl.TEXTURE_2D_ARRAY,ah);
  gl.texParameteri(gl.TEXTURE_2D_ARRAY,gl.TEXTURE_WRAP_S,gl.REPEAT);
  gl.texImage3D(gl.TEXTURE_2D_ARRAY,0,gl.RGBA8,8,1,8,0,gl.RGBA,gl.UNSIGNED_BYTE,stripes);
  constants.set([0,0,4,0],148);
  const dark=render(repeat([0,0,0]),{x:.0625,span:.001}),light=render(repeat([0,0,0]),{x:.1875,span:.001});
  close(dark.slice(0,3),plain.slice(0,3).map(v=>v*(1-alpha)),'sub-mask-texel dark detail');
  close(light.slice(0,3),plain.slice(0,3).map(v=>v*(1-alpha)+255*alpha),'sub-mask-texel light detail');
  close(render(repeat([0,0,0]),{x:1.1875,span:.001}),light,'detail repeats in meters');
  close(render(repeat([0,0,0]),{x:.09375,scale:2,span:.001}),light,'material texel density independent of decal footprint');
  constants.set([0,0,1,0],148);
  close(render(repeat([0,0,0]),{x:1.1875,span:.001}),plain,'detail respects coverage bounds');
  gl.activeTexture(gl.TEXTURE1);gl.bindTexture(gl.TEXTURE_2D_ARRAY,ah);
  gl.texParameteri(gl.TEXTURE_2D_ARRAY,gl.TEXTURE_WRAP_S,gl.CLAMP_TO_EDGE);
  gl.texImage3D(gl.TEXTURE_2D_ARRAY,0,gl.RGBA8,1,1,8,0,gl.RGBA,gl.UNSIGNED_BYTE,new Uint8Array(colors.flat()));
  constants[2201]=0;
  constants[2202]=0;
  }
  // Exercise both packed index pairs, the 8-bit boundary and the highest layer.
  for(let i=0;i<512;i++)constants.set([10,10,1,0],148+i*4);
  const uploadIndices=()=>{
    gl.activeTexture(gl.TEXTURE9);gl.bindTexture(gl.TEXTURE_2D,decalIndices);
    gl.texSubImage2D(gl.TEXTURE_2D,0,0,0,256,4,gl.RGBA,gl.UNSIGNED_BYTE,indexBytes);
  };
  for(const id of [255,256,511]){
    constants.set([0,0,1,31],148+id*4);
    indexBytes[0]=id&255;indexBytes[1]=id>>8;uploadIndices();
    close(render(repeat([0,0,0])),overlay,'page list reaches global decal '+id+' and layer 31');
    constants.set([10,10,1,0],148+id*4);
  }
  constants.set([0,0,1,31],148+511*4);
  indexBytes[0]=0;indexBytes[1]=0;indexBytes[2]=255;indexBytes[3]=1;uploadIndices();
  constants[2196]=2;
  close(render(repeat([0,0,0])),overlay,'BA pair preserves the high index byte');
  for(let i=0;i<512;i++){indexBytes[i*2]=i&255;indexBytes[i*2+1]=i>>8;}uploadIndices();
  constants[2196]=512;
  close(render(repeat([0,0,0])),overlay,'page list processes all 512 entries');
  constants[2200+31*4]=1;
  close(render(repeat([0,0,0])),modulated,'layer 31 reads its own parameters');
  constants[2200+31*4]=0;
  constants[2196]=0;
  close(render(repeat([0,0,0])),plain,'empty page skips all global decals');
  constants[2196]=1;
  close(render(repeat([0,0,0])),plain,'page list excludes overlapping unlisted decals');

  const link=(vs,fs,feedback)=>{
    const p=gl.createProgram();gl.attachShader(p,compile(gl.VERTEX_SHADER,vs));gl.attachShader(p,compile(gl.FRAGMENT_SHADER,fs));
    if(feedback)gl.transformFeedbackVaryings(p,['probe'],gl.INTERLEAVED_ATTRIBS);
    gl.linkProgram(p);if(!gl.getProgramParameter(p,gl.LINK_STATUS))throw Error(gl.getProgramInfoLog(p));return p;
  };
  const shaderPrefix=(shader,overrides)=>'precision highp sampler2DArray;\n#define CC_DEVICE_SUPPORT_FLOAT_TEXTURE 0\n#define CC_PLATFORM_ANDROID_AND_WEBGL 0\n#define CC_ENABLE_WEBGL_HIGHP_STRUCT_VALUES 0\n'
    +shader.defines.map(d=>'#define '+d.name+' '+(overrides[d.name]??d.default??d.range?.[0]??0)).join('\n')+'\n';
  // Creator validates the GLSL 100 fallback during Effect import too. A varying
  // declared only by the fragment stage can invalidate the ENTIRE terrain asset,
  // even when the native runtime itself uses GLSL 300/450.
  const gl1=document.createElement('canvas').getContext('webgl');
  if(!gl1)throw Error('WebGL1 import-compatibility context unavailable');
  gl1.getExtension('OES_standard_derivatives');
  for(const shader of [...baseEffect.shaders, ...decalEffect.shaders]){
    const prefix=shaderPrefix(shader,{USE_INSTANCING:1}).replace('precision highp sampler2DArray;\n','');
    const program=gl1.createProgram();
    for(const [stage,source]of [[gl1.VERTEX_SHADER,shader.glsl1.vert],[gl1.FRAGMENT_SHADER,shader.glsl1.frag]]){
      const s=gl1.createShader(stage);gl1.shaderSource(s,prefix+source);gl1.compileShader(s);
      if(!gl1.getShaderParameter(s,gl1.COMPILE_STATUS))throw Error('GLSL100: '+gl1.getShaderInfoLog(s));
      gl1.attachShader(program,s);
    }
    gl1.linkProgram(program);
    if(!gl1.getProgramParameter(program,gl1.LINK_STATUS))throw Error('GLSL100: '+gl1.getProgramInfoLog(program));
    gl1.deleteProgram(program);
  }
  for(const shader of [...baseEffect.shaders, ...decalEffect.shaders])for(const unlit of [0,1])for(const shadow of [0,1,2]){
    const prefix=shaderPrefix(shader,{USE_INSTANCING:1,LANDSCAPE_DEBUG_UNLIT:unlit,
      CC_RECEIVE_SHADOW:shadow?1:0,CC_SHADOW_TYPE:2,CC_DIR_LIGHT_SHADOW_TYPE:shadow,CC_SUPPORT_CASCADED_SHADOW_MAP:1});
    link(prefix+shader.glsl3.vert+'\n',prefix+shader.glsl3.frag+'\n');
  }
  const probeSource=decal=>[
    'precision highp float;precision highp sampler2DArray;',
    '#define USE_INSTANCING 1',
    '#define LANDSCAPE_TILE_RESOLUTION 129',
    '#define LANDSCAPE_HEIGHT_BORDER 4',
    '#define LANDSCAPE_HEIGHT_RESOLUTION 137',
    '#define LANDSCAPE_SHADOW_PASS 0','#define LANDSCAPE_WIREFRAME 0','#define LANDSCAPE_HEIGHT_UNORM 0',
    '#define CCGetWorldMatrix(m) m = mat4(1.0)',
    'uniform vec4 holeParams,terrainParams,morphCameraPos,decalControl,lodMorph[9];',
    'struct SurfacesStandardVertexIntermediate {vec3 position;vec3 normal;vec4 tangent;vec2 texCoord;};',
    vertexChunks[decal],
    'uniform vec2 testUV;out vec4 probe;',
    'void main(){SurfacesStandardVertexIntermediate v;v.position=vec3(testUV,0);probe=vec4(SurfacesVertexModifyLocalPos(v),0.0);gl_Position=vec4(0,0,0,1);}'
  ].join('\n');
  const probePrograms=[link(probeSource(0),'precision highp float;out vec4 c;void main(){c=vec4(1);}',true),link(probeSource(1),'precision highp float;out vec4 c;void main(){c=vec4(1);}',true)];
  gl.activeTexture(gl.TEXTURE15);gl.bindTexture(gl.TEXTURE_2D_ARRAY,gl.createTexture());
  gl.texParameteri(gl.TEXTURE_2D_ARRAY,gl.TEXTURE_MIN_FILTER,gl.NEAREST);gl.texParameteri(gl.TEXTURE_2D_ARRAY,gl.TEXTURE_MAG_FILTER,gl.NEAREST);
  gl.pixelStorei(gl.UNPACK_ALIGNMENT,1);
  gl.texImage3D(gl.TEXTURE_2D_ARRAY,0,gl.R16UI,129,129,1,0,gl.RED_INTEGER,gl.UNSIGNED_SHORT,new Uint16Array(129*129));
  const outBuffer=gl.createBuffer();gl.bindBuffer(gl.TRANSFORM_FEEDBACK_BUFFER,outBuffer);gl.bufferData(gl.TRANSFORM_FEEDBACK_BUFFER,16,gl.DYNAMIC_READ);gl.bindBufferBase(gl.TRANSFORM_FEEDBACK_BUFFER,0,outBuffer);
  const terrainTexture=gl.createTexture();gl.activeTexture(gl.TEXTURE7);gl.bindTexture(gl.TEXTURE_2D_ARRAY,terrainTexture);
  gl.texParameteri(gl.TEXTURE_2D_ARRAY,gl.TEXTURE_MIN_FILTER,gl.LINEAR);gl.texParameteri(gl.TEXTURE_2D_ARRAY,gl.TEXTURE_MAG_FILTER,gl.LINEAR);gl.texParameteri(gl.TEXTURE_2D_ARRAY,gl.TEXTURE_WRAP_S,gl.CLAMP_TO_EDGE);gl.texParameteri(gl.TEXTURE_2D_ARRAY,gl.TEXTURE_WRAP_T,gl.CLAMP_TO_EDGE);
  const heights=new Uint8Array(137*137*4);
  for (let z = 0; z < 137; ++z) {
    for (let x = 0; x < 137; ++x) {
      const h = Math.round((.2 + .1 * Math.sin(Math.max(0, Math.min(128, x - 4)) * .1) * Math.cos(Math.max(0, Math.min(128, z - 4)) * .05)) * 65535);
      heights.set([h >> 8, h & 255, 0, 255], (z * 137 + x) * 4);
    }
  }
  gl.texImage3D(gl.TEXTURE_2D_ARRAY,0,gl.RGBA8,137,137,1,0,gl.RGBA,gl.UNSIGNED_BYTE,heights);
  gl.activeTexture(gl.TEXTURE8);gl.bindTexture(gl.TEXTURE_2D_ARRAY,gl.createTexture());gl.texParameteri(gl.TEXTURE_2D_ARRAY,gl.TEXTURE_MIN_FILTER,gl.LINEAR);gl.texParameteri(gl.TEXTURE_2D_ARRAY,gl.TEXTURE_MAG_FILTER,gl.LINEAR);gl.texImage3D(gl.TEXTURE_2D_ARRAY,0,gl.RGBA8,1,1,1,0,gl.RGBA,gl.UNSIGNED_BYTE,new Uint8Array([128,0,0,255]));
  const probe=(uv,{decal=1,scale=0,enabled=1,camera=[-2,4,-2],range=[2,12],mapping=[0,0,0,0],grid=[0,0,8,8],nodeSize=16,nodeOrigin=[0,0],fade=1}={})=>{
    const p=probePrograms[decal];gl.useProgram(p);
    const u=(n,...v)=>gl.uniform4f(gl.getUniformLocation(p,n),...v);
    const a=(n,...v)=>{const l=gl.getAttribLocation(p,n);if(l>=0){gl.disableVertexAttribArray(l);gl.vertexAttrib4f(l,...v);}};
    a('a_gridInst',...nodeOrigin,nodeSize,0);
    a('a_mappingInst',...mapping);
    a('a_tileInst',0,0,16,0);
    a('a_decalRegion',0,0,16,0);
    a('a_decalGrid',...grid);
    a('a_decalFade',scale,fade,0,0);
    u('terrainParams',10,0,0,0);u('morphCameraPos',...camera,0);u('decalControl',enabled,0,0,0);u('lodMorph[0]',...range,0,0);
    gl.uniform2f(gl.getUniformLocation(p,'testUV'),...uv);gl.uniform1i(gl.getUniformLocation(p,'heightmap'),7);gl.uniform1i(gl.getUniformLocation(p,'decalHeightMap'),8);
    gl.uniform1i(gl.getUniformLocation(p,'holeSplatmap'),15);
    gl.enable(gl.RASTERIZER_DISCARD);gl.beginTransformFeedback(gl.POINTS);gl.drawArrays(gl.POINTS,0,1);gl.endTransformFeedback();gl.disable(gl.RASTERIZER_DISCARD);
    const result=new Float32Array(4);gl.getBufferSubData(gl.TRANSFORM_FEEDBACK_BUFFER,0,result);return [...result];
  };
  const approx=(a,b,label)=>close(a,b,label,3e-5);
  // Reference geometry comes from executing the directly sampled terrain variant,
  // then locating the rendered triangle on the CPU at a fixed XZ coordinate.
  // This is deliberately independent of the decal shader's 2x2 block search.
  const terrainMesh=options=>Array.from({length:17*17},(_,i)=>
    probe([i%17/16,Math.floor(i/17)/16],{...options,decal:0}));
  const onTerrain=(mesh,xz)=>{
    for(let z=0;z<16;z++)for(let x=0;x<16;x++){
      const i=z*17+x;
      for(const ids of [[i,i+1,i+17],[i+18,i+17,i+1]]){
        const [a,b,c]=ids.map(i=>mesh[i]);
        const ab=[b[0]-a[0],b[2]-a[2]],ac=[c[0]-a[0],c[2]-a[2]],ap=[xz[0]-a[0],xz[1]-a[2]];
        const det=ab[0]*ac[1]-ab[1]*ac[0];if(Math.abs(det)<1e-8)continue;
        const u=(ap[0]*ac[1]-ap[1]*ac[0])/det,v=(ab[0]*ap[1]-ab[1]*ap[0])/det;
        if(Math.min(u,v,1-u-v)<-1e-6)continue;
        return [xz[0],a[1]*(1-u-v)+b[1]*u+c[1]*v,xz[1],a[3]*(1-u-v)+b[3]*u+c[3]*v];
      }
    }
    throw Error('No reference triangle at '+xz);
  };
  const mesh=terrainMesh({});
  for(let i=0;i<80;i++){
    const uv=[.02+rand()*.96,.02+rand()*.96];
    const flat=probe(uv);
    approx(flat,onTerrain(mesh,uv.map(v=>v*8)),'fixed vertex lies on actual morphed terrain');
    const raised=probe(uv,{scale:.6});
    approx([raised[0],raised[2],raised[3]],[flat[0],flat[2],flat[3]],'raising preserves VT position and normal morph');
    approx([raised[1]-flat[1]],[32768/65535*.6],'downloaded height decoding');
    approx(probe(uv,{scale:.6,enabled:0}),flat,'F12 recovers planar geometry');
  }
  for(const x of [.13,.4,.9]){
    approx(probe([1,x],{scale:.6,grid:[0,0,1,1]}),probe([0,x],{scale:.6,grid:[1,0,1,1]}),'shared fixed-grid boundary');
  }
  for(const fade of [0,.001,.1,.5,.9,1])for(const uv of [[.3,.6],[.9,.1],[.1,.2]]){
    const flat=probe(uv),raised=probe(uv,{fade,scale:.6});
    approx([raised[1]-flat[1]],[32768/65535*.6*fade],'one fade factor for the whole decal');
  }
  // All morph states, including near-degenerate triangles and complete collapse.
  const sampleUVs=[[0,0],[1,1],[.125,.125],[.24999,.25001],[.9,.01]];
  for(let i=0;i<15;i++)sampleUVs.push([rand(),rand()]);
  for(const range of [[100,200],[2,20],[2,12],[0,8],[0,.001]]){
    const options={range},mesh=terrainMesh(options);
    for(const uv of sampleUVs){
      const a=probe(uv,options);
      approx([a[0],a[2]],uv.map(v=>v*8),'XZ never follows terrain morph');
      approx(a,onTerrain(mesh,uv.map(v=>v*8)),'height at fixed point matches selected triangles');
    }
  }
  // Cached endpoint heights must also match every edge-constraint combination.
  // Packed two-bit edge states: 01 coarser, 10 finer (left/right/bottom/top).
  for (const mapping of [[0,85,0,0], [0,170,0,0], [0,153,0,0], [0,102,0,0]]) {
    for (const range of [[100,200], [2,20], [0,.001]]) {
      const options = { mapping, range, grid: [0,0,16,16] };
      const mesh = terrainMesh(options);
      for (const uv of [...sampleUVs, [0,.3], [1,.3], [.3,0], [.3,1]]) {
        approx(probe(uv, options), onTerrain(mesh, uv.map(v => v * 16)), 'cached heights preserve constrained edges');
      }
    }
  }
  // The fine edge collapses onto the adjacent coarse edge, which is pinned by
  // its finer-neighbor mask even when the distance morph would move it.
  for(let j=0;j<=16;j++){
    const fine=probe([1,j/16],{decal:0,mapping:[0,4,0,0]});
    const coarse=probe([0,Math.floor(j/2)/16],{decal:0,nodeSize:32,nodeOrigin:[16,0],mapping:[0,2,0,0]});
    approx(fine.slice(0,3),coarse.slice(0,3),'fine-to-coarse stitched edge is continuous');
  }
  for(const uv of sampleUVs){
    approx(probe(uv,{mapping:[37,0,0,0]}),probe(uv),'VT mapping changes cannot retessellate a fixed grid');
  }
  // A high-frequency decal exposes the former bug: moving terrain vertices
  // used to sweep over peaks in this map and visibly change the stone shape.
  const detail=new Uint8Array(17*17*4);
  for(let z=0;z<17;z++)for(let x=0;x<17;x++){
    const h=Math.round((.5+.45*Math.sin(x*2)*Math.cos(z*1.7))*65535);
    detail.set([h>>8,h&255,0,255],(z*17+x)*4);
  }
  gl.activeTexture(gl.TEXTURE8);gl.texImage3D(gl.TEXTURE_2D_ARRAY,0,gl.RGBA8,17,17,1,0,gl.RGBA,gl.UNSIGNED_BYTE,detail);
  for(const uv of sampleUVs){
    const reference=probe(uv,{scale:.6})[1]-probe(uv)[1];
    for(let frame=0;frame<=20;frame++){
      const options={camera:[-2+frame*.25,4,-2]};
      const flat=probe(uv,options),raised=probe(uv,{...options,scale:.6});
      approx([raised[1]-flat[1]],[reference],'camera motion preserves the sampled stone height');
      approx([raised[0],raised[2]],uv.map(v=>v*8),'camera motion preserves stone XZ');
    }
  }
  // Execute the complete production vertex entries, capturing world positions
  // before projection. A light camera may differ arbitrarily from the main
  // camera: neither the shadow entry nor cc_cameraPos may change CDLOD morph.
  const identity=[1,0,0,0,0,1,0,0,0,0,1,0,0,0,0,1];
  for(const decal of [0,1]){
    const programs=(decal ? decalEffect : baseEffect).shaders.slice(0,2).map(shader=>{
      const prefix=shaderPrefix(shader,{USE_INSTANCING:1,CC_RECEIVE_SHADOW:1,CC_USE_FOG:4});
      const vs=prefix+shader.glsl3.vert.replace(/void main\(\)/,'void terrainEntry()')
        +'\nout vec4 probe;void main(){terrainEntry();probe=vec4(VSOutput_worldPos,1.0);}';
      const p=link(vs,'precision highp float;out vec4 c;void main(){c=vec4(1);}',true);
      const blocks=[];
      for(let i=0;i<gl.getProgramParameter(p,gl.ACTIVE_UNIFORM_BLOCKS);i++){
        const buffer=gl.createBuffer(),data=new Float32Array(gl.getActiveUniformBlockParameter(p,i,gl.UNIFORM_BLOCK_DATA_SIZE)/4);
        const indices=gl.getActiveUniformBlockParameter(p,i,gl.UNIFORM_BLOCK_ACTIVE_UNIFORM_INDICES);
        const offsets=gl.getActiveUniforms(p,indices,gl.UNIFORM_OFFSET),members={};
        indices.forEach((index,j)=>{const u=gl.getActiveUniform(p,index);members[u.name.split('.').pop()]=offsets[j]/4;
          if(u.type===gl.FLOAT_MAT4)data.set(identity,offsets[j]/4);});
        gl.uniformBlockBinding(p,i,i);blocks.push({buffer,data,members});
      }
      return {p,blocks};
    });
    const execute=({p,blocks},uv,camera,passCamera,range)=>{
      gl.useProgram(p);
      const values={terrainParams:[10,0,0,0],morphCameraPos:[...camera,0],
        decalControl:[1,0,0,0],'lodMorph[0]':[...range,0,0],cc_cameraPos:[...passCamera,1]};
      blocks.forEach(({buffer,data,members},i)=>{
        for(const [name,value]of Object.entries(values))if(name in members)data.set(value,members[name]);
        // The projection really changes with the pass, while geometry must not.
        if('cc_matLightViewProj' in members)data[members.cc_matLightViewProj+12]=passCamera[0];
        gl.bindBuffer(gl.UNIFORM_BUFFER,buffer);gl.bufferData(gl.UNIFORM_BUFFER,data,gl.DYNAMIC_DRAW);
        gl.bindBufferBase(gl.UNIFORM_BUFFER,i,buffer);
      });
      const attributes={a_position:[...uv,0,1],a_normal:[0,1,0,0],a_tangent:[1,0,0,1],
        a_matWorld0:[1,0,0,0],a_matWorld1:[0,1,0,0],a_matWorld2:[0,0,1,0],
        a_gridInst:[0,0,16,0],a_mappingInst:[0,0,0,0],a_tileInst:[0,0,16,0],
        a_decalRegion:[0,0,16,0],
        a_decalGrid:[0,0,8,8],a_decalFade:[.6,1,0,0],a_localShadowBiasAndProbeId:[0,0,0,0]};
      for(const [name,value]of Object.entries(attributes)){
        const l=gl.getAttribLocation(p,name);if(l>=0){gl.disableVertexAttribArray(l);gl.vertexAttrib4f(l,...value);}
      }
      gl.uniform1i(gl.getUniformLocation(p,'heightmap'),7);gl.uniform1i(gl.getUniformLocation(p,'decalHeightMap'),8);
      gl.uniform1i(gl.getUniformLocation(p,'holeSplatmap'),15);
      gl.enable(gl.RASTERIZER_DISCARD);gl.beginTransformFeedback(gl.POINTS);gl.drawArrays(gl.POINTS,0,1);
      gl.endTransformFeedback();gl.disable(gl.RASTERIZER_DISCARD);
      const out=new Float32Array(4);gl.getBufferSubData(gl.TRANSFORM_FEEDBACK_BUFFER,0,out);return [...out].slice(0,3);
    };
    for(const range of [[100,200],[2,12],[0,.001]])for(const camera of [[-2,4,-2],[6,3,4]])for(const uv of sampleUVs.slice(0,5)){
      const reference=execute(programs[0],uv,camera,camera,range);
      approx(reference,probe(uv,{decal,scale:.6,range,camera,mapping:[0,0,0,0]}).slice(0,3),'full entry preserves displaced geometry');
      for(const lightCamera of [[-100,200,-70],[500,800,400]]){
        approx(execute(programs[1],uv,camera,lightCamera,range),reference,'shadow entry reuses main-camera geometry');
      }
    }
    for(const {p,blocks}of programs){gl.deleteProgram(p);for(const b of blocks)gl.deleteBuffer(b.buffer);}
  }

  // Exercise the production shadow fragment and PCF with a plane that cannot
  // shadow itself. Different sampling positions represent a moving CSM grid.
  const depthShader=baseEffect.shaders[1];
  if(!gl.getExtension('EXT_color_buffer_float'))throw Error('Shadow float rendering unavailable');
  for(const format of [0,1]){
    const depthPrefix=shaderPrefix(depthShader,{USE_INSTANCING:1,CC_USE_FOG:4,CC_SHADOWMAP_FORMAT:format});
    const replaceMain=s=>s.replace(/void main\s*\(\s*\)/,'void unusedEntry()');
    const depthVS=replaceMain(depthShader.glsl3.vert)+`
      void main(){vec2 uv=a_position.xy;gl_Position=vec4(uv*2.0-1.0,0,1);
      v_clip_depth=vec2((0.2+uv.x*0.4+uv.y*0.2)*2.0-1.0,1.0);}`;
    const depthProgram=link(depthPrefix+depthVS,depthPrefix+depthShader.glsl3.frag);
    const shadowBlocks=[];
    for(let i=0;i<gl.getProgramParameter(depthProgram,gl.ACTIVE_UNIFORM_BLOCKS);i++){
      const buffer=gl.createBuffer(),data=new Float32Array(gl.getActiveUniformBlockParameter(depthProgram,i,gl.UNIFORM_BLOCK_DATA_SIZE)/4);
      const ids=gl.getActiveUniformBlockParameter(depthProgram,i,gl.UNIFORM_BLOCK_ACTIVE_UNIFORM_INDICES);
      const offsets=gl.getActiveUniforms(depthProgram,ids,gl.UNIFORM_OFFSET);
      const whpb=[...ids].findIndex(id=>gl.getActiveUniform(depthProgram,id).name.endsWith('cc_shadowWHPBInfo'));
      gl.uniformBlockBinding(depthProgram,i,i);gl.bindBufferBase(gl.UNIFORM_BUFFER,i,buffer);
      shadowBlocks.push({buffer,data,pcf:whpb<0?-1:offsets[whpb]/4+2});
    }
    const shadowTexture=gl.createTexture();gl.activeTexture(gl.TEXTURE10);gl.bindTexture(gl.TEXTURE_2D,shadowTexture);
    gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MIN_FILTER,gl.NEAREST);gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MAG_FILTER,gl.NEAREST);
    gl.texImage2D(gl.TEXTURE_2D,0,format?gl.RGBA8:gl.RGBA32F,32,32,0,gl.RGBA,format?gl.UNSIGNED_BYTE:gl.FLOAT,null);
    const shadowFBO=gl.createFramebuffer();gl.bindFramebuffer(gl.FRAMEBUFFER,shadowFBO);
    gl.framebufferTexture2D(gl.FRAMEBUFFER,gl.COLOR_ATTACHMENT0,gl.TEXTURE_2D,shadowTexture,0);gl.drawBuffers([gl.COLOR_ATTACHMENT0]);
    if(gl.checkFramebufferStatus(gl.FRAMEBUFFER)!==gl.FRAMEBUFFER_COMPLETE)throw Error('Shadow float framebuffer unavailable');
    gl.useProgram(depthProgram);const quad=gl.createBuffer();gl.bindBuffer(gl.ARRAY_BUFFER,quad);
    gl.bufferData(gl.ARRAY_BUFFER,new Float32Array([0,0,1,0,0,1,1,0,1,1,0,1]),gl.STATIC_DRAW);
    const depthPos=gl.getAttribLocation(depthProgram,'a_position');gl.enableVertexAttribArray(depthPos);gl.vertexAttribPointer(depthPos,2,gl.FLOAT,false,0,0);
    gl.viewport(0,0,32,32);
    const depths=format?new Uint8Array(32*32*4):new Float32Array(32*32*4);
    for(const pcf of [0,1,2,3]){
      for(const {buffer,data,pcf:offset}of shadowBlocks){
        if(offset>=0)data[offset]=pcf;
        gl.bindBuffer(gl.UNIFORM_BUFFER,buffer);gl.bufferData(gl.UNIFORM_BUFFER,data,gl.DYNAMIC_DRAW);
      }
      gl.drawArrays(gl.TRIANGLES,0,6);gl.readPixels(0,0,32,32,gl.RGBA,format?gl.UNSIGNED_BYTE:gl.FLOAT,depths);
      const taps=pcf===0?[0]:pcf===1?[0,1]:pcf===2?[-1,0,1]:[-2,-1,0,1,2];
      for(const uv of [[.41,.37],[.42,.38],[.43,.39],[.47,.44]]){
        const planeDepth=.2+uv[0]*.4+uv[1]*.2-0.00001;
        let lit=0,occluded=0;
        for(const y of taps)for(const x of taps){
          const tx=Math.floor(uv[0]*32)+x,ty=Math.floor(uv[1]*32)+y;
          const at=(ty*32+tx)*4;
          const stored=format?[1,255,65025,16581375].reduce((sum,weight,i)=>sum+depths[at+i]/255/weight,0):depths[at];
          lit+=stored>=planeDepth?1:0;
          // A receiver behind this plane must still see a real shadow.
          occluded+=stored<planeDepth+.15?1:0;
        }
        close([lit,occluded],[taps.length**2,taps.length**2],'format '+format+' PCF '+pcf+' suppresses plane acne but preserves occlusion',0);
      }
    }
    gl.disableVertexAttribArray(depthPos);
    gl.deleteFramebuffer(shadowFBO);gl.deleteTexture(shadowTexture);gl.deleteBuffer(quad);gl.deleteProgram(depthProgram);
    for(const {buffer}of shadowBlocks)gl.deleteBuffer(buffer);
  }
  if(gl.getError()!==gl.NO_ERROR)throw Error('Shadow depth GPU error');
  result.textContent='PASS: slope shadow depth and occlusion; base/decal/unlit/receive-shadow/CSM variants linked; main and shadow geometry match; '+checks+' GPU checks passed.';
} catch(e) { result.textContent='FAIL: '+e.stack; }
