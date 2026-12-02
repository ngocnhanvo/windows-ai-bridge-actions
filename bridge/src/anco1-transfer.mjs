// This specific localhost Anco1 installation is owner-confirmed test-only.
// The relay never accepts a remote SQL credential, database name or arbitrary command.
const stages=new Set(['status','confirm','prepare','effect'].map(s=>'browser.anco1.transfer.'+s));
export function localTransferGuard(command){
  if(!stages.has(command?.action)||command.site!=='http://localhost/anco1/'||
     typeof command.documentNumber!=='string'||!/^PVC\/\d{5}\/\d{2}$/.test(command.documentNumber))return null;
  return {localTest:true};
}
