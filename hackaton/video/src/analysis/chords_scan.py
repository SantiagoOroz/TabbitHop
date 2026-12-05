"""Independent chord scan of a guitar recording (24 major/minor triad templates on a 12-bin chroma).
usage: chords_scan.py <wav> [t0 t1]  -> run-length list of chords. Used to find which chords each recording plays."""
import sys, numpy as np, soundfile as sf
from scipy.signal import stft
NOTES=['C','C#','D','D#','E','F','F#','G','G#','A','A#','B']
def chroma_frames(x,sr,hop=0.1,win=0.4):
    n=int(win*sr); h=int(hop*sr)
    f,t,Z=stft(x,sr,nperseg=n,noverlap=n-h,nfft=32768,boundary=None,padded=False)
    S=np.abs(Z)
    sel=(f>=70)&(f<=2000)
    f=f[sel]; S=S[sel]
    midi=69+12*np.log2(f/440.0)
    pc=np.round(midi).astype(int)%12
    cents=np.abs(midi-np.round(midi))
    wgt=(cents<0.4)*1.0
    C=np.zeros((12,S.shape[1]))
    for k in range(12): C[k]=(S[pc==k]*wgt[pc==k,None]).sum(0)
    return t,C
def templates():
    T={}
    for r in range(12):
        for q,iv in (('',(0,4,7)),('m',(0,3,7))):
            v=np.zeros(12)
            for i,k in enumerate(iv): v[(r+k)%12]=1.0 if i!=1 else .85
            T[NOTES[r]+q]=v/np.linalg.norm(v)
    return T
T=templates(); names=list(T); M=np.stack([T[n] for n in names])
def label(C):
    Cn=C/(np.linalg.norm(C,axis=0,keepdims=True)+1e-12)
    sc=M@Cn
    return [names[i] for i in sc.argmax(0)], sc.max(0)
if __name__=='__main__':
    x,sr=sf.read(sys.argv[1]); x=x if x.ndim==1 else x.mean(1)
    t0=float(sys.argv[2]) if len(sys.argv)>2 else 0; t1=float(sys.argv[3]) if len(sys.argv)>3 else len(x)/sr
    x=x[int(t0*sr):int(t1*sr)]
    t,C=chroma_frames(x,sr)
    lab,s=label(C)
    # median-ish smoothing: majority over 5 frames
    from collections import Counter
    sm=[Counter(lab[max(0,i-4):i+5]).most_common(1)[0][0] for i in range(len(lab))]
    runs=[];cur=sm[0];st=0
    for i,l in enumerate(sm+[None]):
        if l!=cur:
            if (i-st)*0.1>=0.8: runs.append((round(t0+st*0.1,1),round((i-st)*0.1,1),cur))
            cur=l;st=i
    print(' '.join(f"{a}s:{c}({d}s)" for a,d,c in runs[:120]))
