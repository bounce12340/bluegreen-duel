(function(){var s=[].slice.call(document.querySelectorAll('.slide')),i=0;
function go(n){i=Math.max(0,Math.min(s.length-1,n));s.forEach(function(e,k){e.classList.toggle('on',k===i)});try{history.replaceState(null,'','#'+(i+1))}catch(e){}}
document.addEventListener('keydown',function(e){var k=e.key;
 if(k==='ArrowRight'||k===' '||k==='PageDown'||k==='Enter'){e.preventDefault();go(i+1)}
 else if(k==='ArrowLeft'||k==='PageUp'||k==='Backspace'){e.preventDefault();go(i-1)}
 else if(k>='1'&&k<='9')go(+k-1);
 else if(k==='f'||k==='F'){var d=document.documentElement;if(document.fullscreenElement)document.exitFullscreen();else if(d.requestFullscreen)d.requestFullscreen()}});
document.addEventListener('click',function(e){go(e.clientX<innerWidth*0.25?i-1:i+1)});
go((parseInt(location.hash.slice(1),10)||1)-1);})();
