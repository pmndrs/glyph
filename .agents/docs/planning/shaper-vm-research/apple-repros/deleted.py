"""Fonts that delete "B" between "A" and "C", each in its own way: deleted.py FOLDER.
All kern A C by -100, the first and the last by GPOS, the others by kerx.
  gpos    morx maps B to 0xFFFF
  kerx    morx maps B to 0xFFFF
  insert  morx puts 0xFFFF in before C
  empty   GSUB puts nothing in place of B"""
import struct,sys
H=lambda *v: struct.pack('>%dH'%len(v),*[x&0xFFFF for x in v]); L=lambda *v: struct.pack('>%dI'%len(v),*v)
A,B,C,GONE=1,2,3,0xFFFF
def layout(tag,kind,sub):
    script=H(1)+b'DFLT'+H(8)+H(4,0)+H(0,0xFFFF,1,0); feature=H(1)+tag+H(8)+H(0,1,0)
    return H(1,0,10,10+len(script),10+len(script)+len(feature))+script+feature+H(1,4)+H(kind,0,1,8)+sub
gpos=layout(b'kern',2,H(1,18,4,0,1,12)+H(1,C,-100)+H(1,1,A))
gsub=layout(b'ccmp',2,H(1,10,1,8)+H(0)+H(1,1,B))
kerx=H(2,0)+L(1)+L(12+16+6+0+2,0,0)+L(1,6,0,0)[:16]+H(A,C,-100)+H(0)
def morx(kind,body):
    sub=L(12+len(body),0x20000000|kind,1)+body
    return H(2,0)+L(1)+L(1,16+len(sub),0,1)+sub
swap=morx(4,H(8,B,1,GONE))
classes=H(8,C,1,4); states=H(0,0,0,0,1)*2
entries=H(0,0,GONE,GONE)+H(0,0x0800|1<<5,0,GONE)
at=20; o1=at+len(classes); o2=o1+len(states); o3=o2+len(entries)
puts=morx(5,L(5,at,o1,o2,o3)+classes+states+entries+H(GONE)+H(0))
def font(extra):
    t={b'OS/2':H(4)+bytes(94),b'head':L(0x10000,0x10000,0,0x5F0F3CF5)+H(0,1000)+bytes(16)+H(0,0,1000,1000,0,8,2,0,0),
       b'hhea':L(0x10000)+H(800,-200,0,600)+bytes(22)+H(4),b'hmtx':H(600,0)*4,b'maxp':L(0x5000)+H(4),
       b'cmap':H(0,1,3,10)+L(12)+H(12,0)+L(28,0,1)+L(65,67,1)}
    t.update(extra); k=len(t); out=L(0x10000)+H(k,64,2,k*16-64); at=12+16*k; body=b''
    for n in sorted(t):
        d=t[n]; out+=n+L(0,at+len(body),len(d)); body+=d+bytes(-len(d)%4)
    return out+body
for name,extra in dict(gpos={b'morx':swap,b'GPOS':gpos},kerx={b'morx':swap,b'kerx':kerx},insert={b'morx':puts,b'kerx':kerx},empty={b'GSUB':gsub,b'GPOS':gpos}).items():
    open(f'{sys.argv[1]}/{name}.ttf','wb').write(font(extra))
