// Previous versions buffered interface gestures in this browser. They are no longer sent to the server.
export function clearLegacyInteractionBuffer(){
  try{
    for(let i=localStorage.length-1;i>=0;i--){
      const key=localStorage.key(i);
      if(key?.startsWith('xyy.workbench.interaction.v1.'))localStorage.removeItem(key);
    }
  }catch{/* Browsing can continue when storage is disabled. */}
}
