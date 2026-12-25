import sys, numpy as np
d,out=sys.argv[1:3]
c=np.load(d+'/constants.npy',allow_pickle=False)
k={r[0].decode() if isinstance(r[0],bytes) else str(r[0]):float(r[1]) for r in c}
a=np.load(d+'/jpl-earthmoon.npy',allow_pickle=False); print(a.shape,a.dtype)
j0,j1=k['jalpha'],k['jomega']; n,ax,t=a.shape; days=(j1-j0)/n
print(j0,j1,days)
np.concatenate([[j0,days,t],a.astype('<f8').ravel()]).astype('<f8').tofile(out)
for jd in (2451545.0,2461400.25):
    s=(jd-j0)/days;r=int(s);x=2*(s-r)-1
    print(jd,[repr(float(np.polynomial.chebyshev.chebval(x,a[r,i]))) for i in range(3)])
