"""Generate original, silent, seamless motion loops for the split-screen library.

Run with Python and Pillow installed, and FFmpeg on PATH. No third-party footage.
"""
import math
import subprocess
from pathlib import Path
from PIL import Image, ImageDraw

W, H, FPS, SECONDS = 640, 480, 24, 5
OUTPUT = Path(__file__).resolve().parents[1] / "src/client/assets/backgrounds"
TAU = math.tau

def blend(a, b, u):
    return tuple(round(x + (y-x)*u) for x,y in zip(a,b))

def frame(name, t):
    img = Image.new("RGB", (W,H), "#101521")
    d = ImageDraw.Draw(img)
    if name == "runner_loop":
        # Original vector endless runner: lane markers and obstacles move towards the viewer.
        d.rectangle((0,0,W,200), fill="#17253a")
        for k in range(12):
            x=k*62-28
            h=40+((k*37)%120)
            d.rectangle((x,200-h,x+44,200),fill="#20354a")
            for y in range(205-h,190,17):
                d.rectangle((x+9,y,x+14,y+5),fill="#52b8c0")
        d.polygon([(0,H),(W,H),(352,192),(288,192)],fill="#24313d")
        for k in (-1,1):
            d.line((320+k*32,192,320+k*310,H),fill="#a3f56a",width=4)
        for lane in (-1/3,1/3):
            for k in range(9):
                z=((k+4*t)%9)/9
                z1=min(1,z+.042)
                y=lambda a: 192+288*a*a
                x=lambda a: 320+lane*(64+576*a*a)
                d.line((x(z),y(z),x(z1),y(z1)), fill="#7797a3",width=max(1,int(6*z)))
        for k in range(4):
            z=(k/4+t)%1
            x=320+((-1)**k)*(.24)*(64+576*z*z)
            y=192+286*z*z
            r=4+24*z*z
            d.rounded_rectangle((x-r,y-r*1.7,x+r,y),radius=max(2,int(r/4)),fill="#ff9579",outline="#ffcfab",width=2)
        # An original stylized moving character, not a branded game.
        cx=320+math.sin(TAU*t*2)*38
        cy=376+math.sin(TAU*t*4)*4
        d.ellipse((cx-24,cy+35,cx+24,cy+45),fill="#101921")
        d.rounded_rectangle((cx-14,cy-30,cx+14,cy+20),radius=9,fill="#9ee96b")
        d.ellipse((cx-9,cy-44,cx+9,cy-26),fill="#deead3")
        a=math.sin(TAU*t*6)*11
        d.line((cx-6,cy+12,cx-12+a,cy+39),fill="#cfebca",width=8)
        d.line((cx+6,cy+12,cx+12-a,cy+39),fill="#cfebca",width=8)
    elif name == "asmr_motion":
        # Readable, satisfying soft-color ripple animation with a rolling bead.
        d.rectangle((0,0,W,H),fill="#23192d")
        for j in range(7):
            for i in range(10):
                x=33+i*64;y=45+j*65
                wave=(math.sin(TAU*(t*2-i*.105-j*.09))+1)/2
                r=18+6*wave
                c=blend((142,96,188),(255,167,195),wave)
                d.ellipse((x-r,y-r,x+r,y+r),fill=c)
                d.arc((x-r+3,y-r+3,x+r-3,y+r-3),195,285,fill="#f6d8f0",width=3)
        cx=320+240*math.sin(TAU*t); cy=240+95*math.cos(TAU*t*2)
        d.ellipse((cx-32,cy-18,cx+32,cy+38),fill="#382747")
        d.ellipse((cx-28,cy-28,cx+28,cy+28),fill="#b6edd8")
        d.ellipse((cx-13,cy-18,cx-3,cy-8),fill="#f4fff4")
    elif name == "nature_calm":
        for y in range(H):
            d.line((0,y,W,y),fill=blend((28,82,105),(220,181,134),y/H))
        d.ellipse((415,80,490,155),fill="#f4d1a5")
        palettes=["#345d72","#386d78","#377e7f","#28716d","#225a60"]
        for j,c in enumerate(palettes):
            ybase=190+j*61
            points=[(x,ybase+18*math.sin(TAU*(x/W*(1+j*.25)+t*(1 if j%2 else -1)))) for x in range(0,W+1,5)]
            d.polygon(points+[(W,H),(0,H)],fill=c)
    elif name == "studio_gradient":
        for y in range(H):
            for x in range(0,W,8):
                u=(math.sin(TAU*(x/W+y/H*.25+t))+1)/2
                d.rectangle((x,y,x+7,y),fill=blend((19,23,48),(84,153,113),u))
        for i in range(7):
            size=60+44*i; a=TAU*(t+i/9)
            cx=320+math.cos(a)*72;cy=240+math.sin(a)*56
            d.ellipse((cx-size,cy-size,cx+size,cy+size),outline="#9cdac1",width=2)
    elif name == "craft_process":
        d.rectangle((0,0,W,H),fill="#ccb38b")
        for j in range(6):
            for i in range(9):
                phase=(t+i*.1+j*.14)%1
                r=16+14*math.sin(math.pi*phase)
                x=35+i*71;y=42+j*80
                c=blend((137,91,72),(87,159,145),.5+.5*math.sin(TAU*phase))
                d.rounded_rectangle((x-r,y-r,x+r,y+r),radius=7,fill=c,outline="#f5d6b5",width=2)
    else:
        d.rectangle((0,0,W,H),fill="#181e2c")
        for j in range(7):
            for i in range(12):
                phase=TAU*(t+i*.11+j*.07)
                x=26+i*54;y=29+j*70
                size=8+14*(.5+.5*math.sin(phase))
                d.rounded_rectangle((x-size,y-size,x+size,y+size),radius=5,fill=blend((55,92,139),(181,233,121),.5+.5*math.cos(phase)))
    return img

def main():
    OUTPUT.mkdir(parents=True, exist_ok=True)
    ids=("kinetic_abstract","nature_calm","studio_gradient","craft_process","runner_loop","asmr_motion")
    for name in ids:
        # Render one frame at a time; only a small animated backdrop is stored.
        command=["ffmpeg","-hide_banner","-loglevel","error","-y","-f","rawvideo","-pixel_format","rgb24","-video_size",f"{W}x{H}","-framerate",str(FPS),"-i","-","-an","-c:v","libx264","-preset","fast","-crf","21","-pix_fmt","yuv420p","-threads","2","-movflags","+faststart",str(OUTPUT/f"{name}.mp4")]
        proc=subprocess.Popen(command,stdin=subprocess.PIPE)
        assert proc.stdin
        for i in range(FPS*SECONDS):
            proc.stdin.write(frame(name,i/(FPS*SECONDS)).tobytes())
        proc.stdin.close()
        if proc.wait():
            raise RuntimeError(f"Encoding failed: {name}")
        subprocess.run(["ffmpeg", "-hide_banner", "-loglevel", "error", "-y", "-ss", "1", "-i", str(OUTPUT / f"{name}.mp4"), "-frames:v", "1", "-vf", "scale=320:-1", "-c:v", "libwebp", "-quality", "82", str(OUTPUT / f"{name}.webp")], check=True)
        print(name, flush=True)

if __name__ == "__main__":
    main()
