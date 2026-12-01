import re, subprocess, sys, xml.etree.ElementTree as ET
def dump():
    subprocess.run(['adb','shell','uiautomator','dump','/sdcard/u.xml'],capture_output=True)
    x=subprocess.run(['adb','exec-out','cat','/sdcard/u.xml'],capture_output=True,text=True).stdout
    try: return ET.fromstring(x[x.index('<'):])
    except Exception: return None
def center(n):
    m=re.findall(r'\d+',n.get('bounds','')); 
    return ((int(m[0])+int(m[2]))//2,(int(m[1])+int(m[3]))//2) if len(m)==4 else None
def tap(n):
    c=center(n)
    if c: subprocess.run(['adb','shell','input','tap',str(c[0]),str(c[1])])
cmd=sys.argv[1]; root=dump()
if root is None: print('NODUMP'); sys.exit(1)
nodes=list(root.iter('node'))
if cmd=='texts': print(' | '.join(sorted({(n.get('text') or n.get('content-desc')) for n in nodes if (n.get('text') or n.get('content-desc'))})[:60]))
elif cmd=='edits': print(len([n for n in nodes if n.get('class','').endswith('EditText')]))
elif cmd=='type':
    e=[n for n in nodes if n.get('class','').endswith('EditText')]; i=int(sys.argv[2])
    if i<len(e): tap(e[i]); subprocess.run(['adb','shell','input','text',sys.argv[3]])
    else: print('NOEDIT'); sys.exit(2)
elif cmd=='taptext':
    t=sys.argv[2].lower()
    exact=[n for n in nodes if (n.get('text') or n.get('content-desc') or '').strip().lower()==t]
    part=[n for n in nodes if t in (n.get('text') or '').lower() and n.get('clickable')=='true']
    m=exact or part
    if m: tap(m[0])
    else: print('NOTEXT'); sys.exit(2)
