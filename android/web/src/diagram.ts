'use strict';
// Runs only in Review's separate, network-blocked WebView, with NO Device bridge.
window.renderDiagram=async(source: string,dark: boolean)=>{
  const status=document.getElementById('status')!,output=document.getElementById('diagram')!;
  status.hidden=false;status.textContent='Rendering diagram…';output.replaceChildren();
  document.documentElement.dataset.theme=dark?'dark':'light';
  document.getElementById('source')!.textContent=source;
  try {
    if(source.length>32000) throw new Error('Diagram exceeds the 32,000 character limit.');
    // Do not let message-supplied directives change the renderer configuration.
    if(/%%\s*\{|^\s*---/m.test(source)) throw new Error('Diagram configuration directives are not supported. Remove the directive or front matter and try again.');
    mermaid.initialize({startOnLoad:false,securityLevel:'strict',theme:dark?'dark':'default',
      maxTextSize:32000,maxEdges:500,suppressErrorRendering:true,
      flowchart:{htmlLabels:false},secure:['securityLevel','startOnLoad','maxTextSize','maxEdges','suppressErrorRendering']});
    const {svg}=await mermaid.render('diagram-svg',source);
    // Mermaid's strict renderer sanitizes its SVG. This WebView has no native
    // interfaces, network, file access, navigation, or subframes even on error.
    output.innerHTML=svg;
    status.hidden=true;
  } catch(error) {
    output.replaceChildren();status.textContent='Could not render this Mermaid diagram.\n'+((error as Error).message ||  'Invalid diagram syntax.');
    (document.getElementById('source')!.parentElement as HTMLDetailsElement).open=true;
  }
};
