'use strict';
window.renderSource=(source,language,dark)=>{
  document.documentElement.dataset.theme=dark?'dark':'light';
  paintCode(document.getElementById('code'),source,language);
};