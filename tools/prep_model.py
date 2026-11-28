import json
import os
import shutil
from PIL import Image

SRC = r'D:\ai助手\assets-src\live2d\幽灵（试用）'
DST = r'D:\ai助手\app\public\live2d\ghost'
SIZE = 2048

os.makedirs(os.path.join(DST, 'textures'), exist_ok=True)

shutil.copyfile(os.path.join(SRC, '幽灵（试用）.moc3'), os.path.join(DST, 'ghost.moc3'))

m = json.load(open(os.path.join(SRC, '幽灵（试用）.model3.json'), encoding='utf-8'))
textures = []
for i, rel in enumerate(m['FileReferences']['Textures']):
    src = os.path.join(SRC, rel)
    out = os.path.join(DST, 'textures', f'texture_{i:02d}.png')
    im = Image.open(src)
    im = im.convert('RGBA')
    if max(im.size) > SIZE:
        im = im.resize((SIZE, SIZE), Image.LANCZOS)
    im.save(out, optimize=True)
    textures.append(f'textures/texture_{i:02d}.png')
    print(out, im.size, os.path.getsize(out) // 1024, 'KB')

m['FileReferences']['Textures'] = textures
m['FileReferences']['Moc'] = 'ghost.moc3'
m['FileReferences']['Physics'] = 'ghost.physics3.json'
m.pop('FileReferences', None)
m['FileReferences'] = {
    'Moc': 'ghost.moc3',
    'Textures': textures,
    'Physics': 'ghost.physics3.json',
}
shutil.copyfile(os.path.join(SRC, '幽灵（试用）.physics3.json'), os.path.join(DST, 'ghost.physics3.json'))

with open(os.path.join(DST, 'ghost.model3.json'), 'w', encoding='utf-8') as f:
    json.dump(m, f, ensure_ascii=False, indent=2)

print('done', DST)
