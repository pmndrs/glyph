# Writes the fonts of this folder: ASCII and é of the repository's Inter, each with one handwritten GSUB, GPOS or BASE.
# python3 make.py   (needs hb-subset and hb-shape)
import struct,subprocess,re,pathlib,tempfile
D=pathlib.Path(__file__).parent
INTER=D/'../../../../benches/fixtures/fonts/inter-v4.1/Inter-Regular.ttf'
with tempfile.TemporaryDirectory() as t:
    BASE=t+'/base.ttf'
    subprocess.run(['hb-subset',str(INTER),'--unicodes=20-7e,e9','--no-hinting','--layout-features=','--name-IDs=1,2,3,4,5,6','-o',BASE],check=True)
    src=open(BASE,'rb').read()
    glyph=lambda c:int(re.search(r'\[(\d+)',subprocess.run(['hb-shape','--no-glyph-names',BASE,c],capture_output=True,text=True,check=True).stdout).group(1))
    A,B,C,Z,e=map(glyph,'ABCZé')
def tables(b):
    return {b[12+16*i:16+16*i]:b[(o:=struct.unpack('>I',b[20+16*i:24+16*i])[0]):o+struct.unpack('>I',b[24+16*i:28+16*i])[0]] for i in range(struct.unpack('>H',b[4:6])[0])}
def write(name,repl,drop=(b'GSUB',b'GPOS',b'GDEF',b'kern',b'BASE')):
    t={k:v for k,v in tables(src).items() if k not in drop};t.update(repl);n=len(t)
    out=struct.pack('>IHHHH',0x10000,n,16,0,0);off=12+16*n;body=b''
    for k in sorted(t):
        d=t[k];out+=k+struct.pack('>III',0,off+len(body),len(d));body+=d+b'\0'*(-len(d)%4)
    (D/(name+'.ttf')).write_bytes(out+body)
w=lambda *v:b''.join(struct.pack('>H',x&0xffff) for x in v)
def layout(tag,lookups):
    # DFLT script, one feature with lookup 0; lookups: [(type, subtable bytes)]
    head=w(1,0,10,30,44)+w(1,0x4446,0x4c54,8,4,0)+w(0,0xffff,1,0)
    head+=w(1)+tag+w(8)+w(0,1,0)
    assert len(head)==44,len(head)
    ll=w(len(lookups));pos=2+2*len(lookups);bodies=b'';offs=[]
    for ty,sub in lookups:
        offs.append(pos+len(bodies));bodies+=w(ty,0,1,8)+sub
    return head+ll+w(*offs)+bodies
def cov(*gs):gs=sorted(gs);return w(1,len(gs),*gs)
assert A<B<C
# cursive: A exits high, B has no anchors at all, C has both
s=w(1,24,3)+w(0,24+10, 0,0, 24+16,24+22)
s=s+b'\0'*(24-len(s))+cov(A,B,C)+w(1,600,300)+w(1,0,-50)+w(1,700,100)
write('cursive-null-record',{b'GPOS':layout(b'curs',[(3,s)])})
single=(1,w(2,8,1,Z)+cov(A)) 
# context format 2: class 2 has no rule set
s=w(2,24,32,2,0,12)+w(1,4)+w(1,1,0,1)+cov(A,B)+w(2,2,A,A,1,B,B,2)
write('context-class-past-sets',{b'GSUB':layout(b'ccmp',[(5,s),single])})
# chained: format, cov, backtrack, input, lookahead, count, sets[2]
h=16;rs=w(1,4)+w(0,1,0,1,0,1);empty=w(2,0);cd=w(2,2,A,A,1,B,B,2);c=cov(A,B)
o1=h;o2=o1+len(rs);o3=o2+len(c);o4=o3+len(cd)
s=w(2,o2,o4,o3,o4,2,0,o1)+rs+c+cd+empty
write('chain-class-past-sets',{b'GSUB':layout(b'ccmp',[(6,s),single])})
s=w(2,10,4,1,150)+cov(A,B,C)
write('single-pos-long-coverage',{b'GPOS':layout(b'kern',[(1,s)])})
s=w(1,10,0x44,150,16)+cov(A)+w(0,0,0x8000)
write('value-dangling-variation',{b'GPOS':layout(b'kern',[(1,s)])})
an=lambda x,y:w(3,x,y,10,0)+w(0,0,0x8000)
s=w(1,14,2)+w(0,22, 22+16,0)+cov(A,C)+an(600,300)+an(0,-50)
write('anchor-dangling-variation',{b'GPOS':layout(b'curs',[(3,s)])})
# BASE: romn baseline whose coordinate names a glyph (é) outside an ASCII subset
s=w(1,0,8,0)+w(0,4)+w(1)+b'latn'+w(8)+w(6,0,0)+w(0,1,6)+w(2,100,e,0)
write('base-reference-glyph',{b'BASE':s})
