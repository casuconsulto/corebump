import test from 'node:test';
import assert from 'node:assert/strict';
import { NesCore, inspectNesCartridge } from '../src/nes-core.js';

function image(mapper, prgUnits, chrUnits, { vertical=false, battery=false, trainer=false }={}) {
  const prg = new Uint8Array(prgUnits*16384), chr = new Uint8Array(chrUnits*8192);
  for (let i=0;i<prg.length;i++) prg[i]=(i>>13)&0xff; // 8k signature
  for (let i=0;i<chr.length;i++) chr[i]=(i>>10)&0xff; // 1k signature
  // reset vector in every possible last window: jmp $8000 at offsets
  for (let base=0;base<prg.length;base+=8192){ prg[base+0x1ffc]=0x00; prg[base+0x1ffd]=0x80; prg[base]=0x4c; prg[base+1]=0x00; prg[base+2]=0x80; }
  const h=new Uint8Array(16); h.set([0x4e,0x45,0x53,0x1a,prgUnits,chrUnits,
    ((mapper&15)<<4)|(vertical?1:0)|(battery?2:0)|(trainer?4:0), mapper&0xf0]);
  const tr=trainer?new Uint8Array(512):new Uint8Array(0);
  if(trainer){tr[0]=0x4c;tr[1]=0x00;tr[2]=0x80;tr[3]=0x60;}
  const out=new Uint8Array(16+tr.length+prg.length+chr.length);
  out.set(h);out.set(tr,16);out.set(prg,16+tr.length);out.set(chr,16+tr.length+prg.length);
  return out;
}
function load(mapper,prg,chr,opts){const c=new NesCore();c.loadMedia(image(mapper,prg,chr,opts));return c;}
const rd=(c,a)=>c.readMemory(a), wr=(c,a,v)=>c.pokeMemory(a,v);

test('batch1 declaration + capacities',()=>{
  const c=load(11,8,16); assert.ok(c.declaration().mediaFormats[0].supportedMappers.includes(113));
  assert.throws(()=>inspectNesCartridge(image(11,16,1)),/mapper-11-prg-size/);
  assert.throws(()=>inspectNesCartridge(image(66,8,8)),/mapper-66-chr-size/);
  assert.throws(()=>inspectNesCartridge(image(17,1,0)),/mapper-17-prg-size/);
});
test('11/66 latch fields',()=>{
  let c=load(11,8,16); wr(c,0x8000,0xf2); assert.equal(rd(c,0x8004),8); assert.equal(c.chrRead(0),120);
  c=load(66,8,4); wr(c,0x8000,0x32); assert.equal(rd(c,0x8004),12); assert.equal(c.chrRead(0),16);
});
test('15 modes + reset clears',()=>{
  const c=load(15,64,0); wr(c,0x8001,0x40|9); assert.equal(rd(c,0x8004),18); assert.equal(rd(c,0xc004),30); assert.equal(c.mirroringMode(),'horizontal');
  wr(c,0x8002,0x80|5); assert.equal(rd(c,0xa004),11); assert.equal(rd(c,0xe004),11);
  c.reset(); assert.equal(c.state.mapper.mode,0); assert.equal(rd(c,0x8004),0);
});
test('34 variants',()=>{
  let c=load(34,4,1,{battery:true}); wr(c,0x8000,1); assert.equal(rd(c,0x8004),4); wr(c,0x7ffd,0); assert.equal(rd(c,0x8004),4);
  c=load(34,4,8); assert.equal(c.cartridge.variant,'nina'); wr(c,0x7ffd,0xff); assert.equal(rd(c,0x8004),4); assert.equal(rd(c,0x7ffd),0xff);
  wr(c,0x7ffe,5); wr(c,0x7fff,6); assert.equal(c.chrRead(0),20); assert.equal(c.chrRead(0x1000),24);
});
test('71 bank + single-screen heuristic',()=>{
  const c=load(71,16,0,{vertical:true}); assert.equal(c.mirroringMode(),'vertical');
  wr(c,0x8000,0x10); assert.equal(c.mirroringMode(),'vertical');
  wr(c,0x9000,0x10); assert.equal(c.mirroringMode(),'single-high');
  wr(c,0xc000,3); assert.equal(rd(c,0x8004),6); assert.equal(rd(c,0xc004),30);
});
test('79/113 expansion decode',()=>{
  let c=load(79,4,8); wr(c,0x8000,0xff); assert.equal(rd(c,0x8004),0);
  wr(c,0x4100,0x0b); assert.equal(rd(c,0x8004),4); assert.equal(c.chrRead(0),24);
  c=load(113,16,16,{vertical:true}); assert.equal(c.mirroringMode(),'horizontal');
  wr(c,0x5f00,0xc9); assert.equal(c.mirroringMode(),'vertical'); assert.equal(c.chrRead(0),72); assert.equal(rd(c,0x8004),4);
});
test('6 magic boot, latch modes, work/scratch, irq, trainer',()=>{
  const c=load(6,16,4,{vertical:true}); assert.equal(rd(c,0x8004),0); assert.equal(rd(c,0xc004),14); assert.equal(c.mirroringMode(),'vertical');
  wr(c,0x8000,0x25); assert.equal(rd(c,0x8004),18); // mode1 bank9
  wr(c,0x42ff,0x80); wr(c,0x8000,0x30); assert.equal(rd(c,0x8004),12); // mode4 32k bank3
  wr(c,0x6000,0xaa); wr(c,0x4500,0x52); assert.equal(rd(c,0x6000),0); wr(c,0x6000,0xbb); wr(c,0x4500,0x42); assert.equal(rd(c,0x6000),0xaa);
  wr(c,0x5000,0x5a); assert.equal(rd(c,0x5000),0x5a);
  wr(c,0x4502,0xfe); wr(c,0x4503,0xff); c.advanceCycles(3); assert.equal(c.state.mapper.irqFlag,true);
  wr(c,0x4501,0); assert.equal(c.state.mapper.irqFlag,false);
  const t=load(6,16,0,{trainer:true}); assert.equal(t.state.cpu.pc,0x7003); assert.equal(t.state.cpu.sp,0xfb);
});
test('17 magic boot top mapped, 4m regs, chr ram capacity, trainer',()=>{
  const c=load(17,32,8); assert.equal(rd(c,0x8004),60); assert.equal(rd(c,0xe004),63);
  wr(c,0x4504,0); assert.equal(rd(c,0x8004),0); assert.equal(c.chrRead(0x400),1);
  wr(c,0x4510,200); assert.equal(c.chrRead(0),0); c.chrWrite(0,0x77); assert.equal(c.chrRead(0),0x77);
  const t=load(17,32,0,{trainer:true}); assert.equal(t.state.cpu.pc,0x7000); assert.equal(t.state.cpu.sp,0xfd);
});
test('snapshot roundtrip batch',()=>{
  for(const [m,p,ch] of [[6,16,4],[11,8,16],[15,64,0],[17,32,8],[34,4,8],[66,8,4],[71,16,0],[79,4,8],[113,16,16]]){
    const c=load(m,p,ch); const snap=c.snapshot();
    const d=load(m,p,ch); d.restore(snap); assert.equal(d.stateHash(),c.stateHash(),`mapper ${m}`);
  }
});
