'use strict';
// Only expose the alpha APK on this phone, never the project or signing key.
const http=require('node:http');
const path=require('node:path');
const fs=require('node:fs');
const {pipeline}=require('node:stream');
const name='sonic-alpha.apk';
const apk=path.resolve(__dirname,'../..',name);
fs.accessSync(apk,fs.constants.R_OK);
const server=http.createServer((req,res)=>{
  if(req.url!=='/'+name || !['GET','HEAD'].includes(req.method)) {
    res.writeHead(404).end();return;
  }
  fs.open(apk,'r',(err,fd)=>{
    if(err) {res.writeHead(404).end();return;}
    fs.fstat(fd,(err,stat)=>{
      if(err) {fs.close(fd,()=>{});res.writeHead(500).end();return;}
      res.writeHead(200,{
        'Content-Type':'application/vnd.android.package-archive',
        'Content-Disposition':`attachment; filename="${name}"`,
        'Content-Length':stat.size,'Cache-Control':'no-store','X-Content-Type-Options':'nosniff'
      });
      if(req.method==='HEAD') {fs.close(fd,()=>{});res.end();return;}
      pipeline(fs.createReadStream(apk,{fd}),res,()=>{});
    });
  });
});
server.listen(0,'127.0.0.1',()=>console.log(`http://localhost:${server.address().port}/${name}`));
